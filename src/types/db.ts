
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "approval_extra_steps": {
                  Row: {
                    "approver_membership_id": string | null,"approver_role": string | null,"created_at": string,"currency": string,"enabled": boolean,"id": string,"kind": string,"notified_at": string | null,"organisation_id": string,"over_days": number | null,"over_kobo": number | null,"seq": number,"set_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "approver_membership_id"?: string | null,"approver_role"?: string | null,"created_at"?: string,"currency"?: string,"enabled": boolean,"id"?: string,"kind": string,"notified_at"?: string | null,"organisation_id": string,"over_days"?: number | null,"over_kobo"?: number | null,"seq": number,"set_by": string
                  }
                  Update: {
                    "approver_membership_id"?: string | null,"approver_role"?: string | null,"created_at"?: string,"currency"?: string,"enabled"?: boolean,"id"?: string,"kind"?: string,"notified_at"?: string | null,"organisation_id"?: string,"over_days"?: number | null,"over_kobo"?: number | null,"seq"?: number,"set_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "approval_extra_steps_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"attendance_settings": {
                  Row: {
                    "attendance": string,"category": Database["public"]['Enums']["worker_category"] | null,"created_at": string,"created_by": string,"department_id": string | null,"department_name": string | null,"effective_from": string,"id": string,"keeps_own": boolean,"organisation_id": string,"scope": string,"site_id": string | null,"version": number,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "attendance": string,"category"?: Database["public"]['Enums']["worker_category"] | null,"created_at"?: string,"created_by": string,"department_id"?: string | null,"department_name"?: string | null,"effective_from": string,"id"?: string,"keeps_own"?: boolean,"organisation_id": string,"scope": string,"site_id"?: string | null,"version": number,"worker_id"?: string | null
                  }
                  Update: {
                    "attendance"?: string,"category"?: Database["public"]['Enums']["worker_category"] | null,"created_at"?: string,"created_by"?: string,"department_id"?: string | null,"department_name"?: string | null,"effective_from"?: string,"id"?: string,"keeps_own"?: boolean,"organisation_id"?: string,"scope"?: string,"site_id"?: string | null,"version"?: number,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "attendance_settings_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "attendance_settings_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "attendance_settings_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"audit_log": {
                  Row: {
                    "action": string,"actor_id": string | null,"after": Json | null,"at": string,"before": Json | null,"channel": string,"entity": string,"entity_id": string | null,"id": string,"organisation_id": string,"reason": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"after"?: Json | null,"at"?: string,"before"?: Json | null,"channel"?: string,"entity": string,"entity_id"?: string | null,"id"?: string,"organisation_id": string,"reason"?: string | null
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"after"?: Json | null,"at"?: string,"before"?: Json | null,"channel"?: string,"entity"?: string,"entity_id"?: string | null,"id"?: string,"organisation_id"?: string,"reason"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "audit_log_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"bank_account_lookups": {
                  Row: {
                    "account_name": string | null,"bank_account_digest": string,"bank_account_last4": string,"bank_code": string,"client_ip": string | null,"created_at": string,"finished_at": string | null,"id": string,"organisation_id": string,"purpose": Database["public"]['Enums']["bank_lookup_purpose"],"requested_by": string,"source": string | null,"status": Database["public"]['Enums']["bank_lookup_status"],"used_at": string | null,"worker_enc_md5": string | null,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "account_name"?: string | null,"bank_account_digest": string,"bank_account_last4": string,"bank_code": string,"client_ip"?: string | null,"created_at"?: string,"finished_at"?: string | null,"id"?: string,"organisation_id": string,"purpose": Database["public"]['Enums']["bank_lookup_purpose"],"requested_by": string,"source"?: string | null,"status"?: Database["public"]['Enums']["bank_lookup_status"],"used_at"?: string | null,"worker_enc_md5"?: string | null,"worker_id"?: string | null
                  }
                  Update: {
                    "account_name"?: string | null,"bank_account_digest"?: string,"bank_account_last4"?: string,"bank_code"?: string,"client_ip"?: string | null,"created_at"?: string,"finished_at"?: string | null,"id"?: string,"organisation_id"?: string,"purpose"?: Database["public"]['Enums']["bank_lookup_purpose"],"requested_by"?: string,"source"?: string | null,"status"?: Database["public"]['Enums']["bank_lookup_status"],"used_at"?: string | null,"worker_enc_md5"?: string | null,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_account_lookups_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bank_account_lookups_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"bank_change_link_origins": {
                  Row: {
                    "change_id": string,"created_at": string,"issued_by": string,"link_id": string,"organisation_id": string,"reviewed_by": string,"typed_account_name": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "change_id": string,"created_at"?: string,"issued_by": string,"link_id": string,"organisation_id": string,"reviewed_by": string,"typed_account_name"?: string | null,"worker_id": string
                  }
                  Update: {
                    "change_id"?: string,"created_at"?: string,"issued_by"?: string,"link_id"?: string,"organisation_id"?: string,"reviewed_by"?: string,"typed_account_name"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_change_link_origins_change_fkey"
      columns: ["organisation_id","change_id"]
isOneToOne: false
      referencedRelation: "bank_detail_changes"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "bank_change_link_origins_link_fkey"
      columns: ["organisation_id","link_id"]
isOneToOne: false
      referencedRelation: "worker_detail_links"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "bank_change_link_origins_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bank_change_link_origins_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"bank_detail_changes": {
                  Row: {
                    "account_name": string,"applied_at": string | null,"applied_notified_at": string | null,"applies_after": string | null,"approved_by": string | null,"bank_account_digest": string | null,"bank_account_enc": string,"bank_account_last4": string,"bank_code": string | null,"bank_lookup_id": string | null,"bank_name": string,"cancelled_at": string | null,"cancelled_by": string | null,"created_at": string,"decided_at": string | null,"decision_note": string | null,"id": string,"name_check": Database["public"]['Enums']["bank_name_check"] | null,"name_check_expected": string | null,"name_check_reason": string | null,"name_check_source": string | null,"organisation_id": string,"previous_account_name": string | null,"previous_bank_account_enc": string | null,"previous_bank_account_last4": string | null,"previous_bank_code": string | null,"previous_bank_name": string | null,"raised_by_worker": boolean,"reason": string | null,"rejected_by": string | null,"requested_by": string,"status": Database["public"]['Enums']["bank_detail_change_status"],"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_name": string,"applied_at"?: string | null,"applied_notified_at"?: string | null,"applies_after"?: string | null,"approved_by"?: string | null,"bank_account_digest"?: string | null,"bank_account_enc": string,"bank_account_last4": string,"bank_code"?: string | null,"bank_lookup_id"?: string | null,"bank_name": string,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"decided_at"?: string | null,"decision_note"?: string | null,"id"?: string,"name_check"?: Database["public"]['Enums']["bank_name_check"] | null,"name_check_expected"?: string | null,"name_check_reason"?: string | null,"name_check_source"?: string | null,"organisation_id": string,"previous_account_name"?: string | null,"previous_bank_account_enc"?: string | null,"previous_bank_account_last4"?: string | null,"previous_bank_code"?: string | null,"previous_bank_name"?: string | null,"raised_by_worker"?: boolean,"reason"?: string | null,"rejected_by"?: string | null,"requested_by"?: string,"status"?: Database["public"]['Enums']["bank_detail_change_status"],"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "account_name"?: string,"applied_at"?: string | null,"applied_notified_at"?: string | null,"applies_after"?: string | null,"approved_by"?: string | null,"bank_account_digest"?: string | null,"bank_account_enc"?: string,"bank_account_last4"?: string,"bank_code"?: string | null,"bank_lookup_id"?: string | null,"bank_name"?: string,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"decided_at"?: string | null,"decision_note"?: string | null,"id"?: string,"name_check"?: Database["public"]['Enums']["bank_name_check"] | null,"name_check_expected"?: string | null,"name_check_reason"?: string | null,"name_check_source"?: string | null,"organisation_id"?: string,"previous_account_name"?: string | null,"previous_bank_account_enc"?: string | null,"previous_bank_account_last4"?: string | null,"previous_bank_code"?: string | null,"previous_bank_name"?: string | null,"raised_by_worker"?: boolean,"reason"?: string | null,"rejected_by"?: string | null,"requested_by"?: string,"status"?: Database["public"]['Enums']["bank_detail_change_status"],"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_detail_changes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bank_detail_changes_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"bank_statement_imports": {
                  Row: {
                    "balance_check": string,"balance_failed_rows": (number)[],"closing_balance_kobo": number | null,"created_at": string,"credit_count": number,"credit_total_kobo": number,"currency": string,"debit_count": number,"debit_total_kobo": number,"file_ext": string,"file_path": string,"format_id": string,"id": string,"imported_by": string,"inserted_count": number,"lines_read": number,"non_transaction_count": number,"opening_balance_kobo": number | null,"organisation_bank_account_id": string,"organisation_id": string,"period_from": string,"period_to": string,"refused_count": number,"refused_rows": NonNullable<Json>,"sha256": string,"size_bytes": number,"skipped_count": number,"status": string,"suspected_count": number
                  }
                  ComputedFields: never
                  Insert: {
                    "balance_check": string,"balance_failed_rows"?: (number)[],"closing_balance_kobo"?: number | null,"created_at"?: string,"credit_count": number,"credit_total_kobo": number,"currency"?: string,"debit_count": number,"debit_total_kobo": number,"file_ext": string,"file_path": string,"format_id": string,"id": string,"imported_by": string,"inserted_count": number,"lines_read": number,"non_transaction_count": number,"opening_balance_kobo"?: number | null,"organisation_bank_account_id": string,"organisation_id": string,"period_from": string,"period_to": string,"refused_count": number,"refused_rows"?: NonNullable<Json>,"sha256": string,"size_bytes": number,"skipped_count": number,"status"?: string,"suspected_count": number
                  }
                  Update: {
                    "balance_check"?: string,"balance_failed_rows"?: (number)[],"closing_balance_kobo"?: number | null,"created_at"?: string,"credit_count"?: number,"credit_total_kobo"?: number,"currency"?: string,"debit_count"?: number,"debit_total_kobo"?: number,"file_ext"?: string,"file_path"?: string,"format_id"?: string,"id"?: string,"imported_by"?: string,"inserted_count"?: number,"lines_read"?: number,"non_transaction_count"?: number,"opening_balance_kobo"?: number | null,"organisation_bank_account_id"?: string,"organisation_id"?: string,"period_from"?: string,"period_to"?: string,"refused_count"?: number,"refused_rows"?: NonNullable<Json>,"sha256"?: string,"size_bytes"?: number,"skipped_count"?: number,"status"?: string,"suspected_count"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_statement_imports_account_fkey"
      columns: ["organisation_id","organisation_bank_account_id"]
isOneToOne: false
      referencedRelation: "organisation_bank_accounts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "bank_statement_imports_format_fkey"
      columns: ["organisation_id","format_id"]
isOneToOne: false
      referencedRelation: "statement_formats"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "bank_statement_imports_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"bank_statement_lines": {
                  Row: {
                    "amount_kobo": number,"balance_kobo": number | null,"bank_reference": string | null,"created_at": string,"currency": string,"direction": string,"duplicate_of_line_id": string | null,"id": string,"import_id": string,"kind": string,"line_hash": string,"narration": string,"occurrence": number,"organisation_bank_account_id": string,"organisation_id": string,"part": string,"position": number,"status": string,"status_at": string | null,"status_by": string | null,"status_reason": string | null,"value_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"balance_kobo"?: number | null,"bank_reference"?: string | null,"created_at"?: string,"currency"?: string,"direction": string,"duplicate_of_line_id"?: string | null,"id"?: string,"import_id": string,"kind"?: string,"line_hash": string,"narration": string,"occurrence": number,"organisation_bank_account_id": string,"organisation_id": string,"part"?: string,"position": number,"status"?: string,"status_at"?: string | null,"status_by"?: string | null,"status_reason"?: string | null,"value_date": string
                  }
                  Update: {
                    "amount_kobo"?: number,"balance_kobo"?: number | null,"bank_reference"?: string | null,"created_at"?: string,"currency"?: string,"direction"?: string,"duplicate_of_line_id"?: string | null,"id"?: string,"import_id"?: string,"kind"?: string,"line_hash"?: string,"narration"?: string,"occurrence"?: number,"organisation_bank_account_id"?: string,"organisation_id"?: string,"part"?: string,"position"?: number,"status"?: string,"status_at"?: string | null,"status_by"?: string | null,"status_reason"?: string | null,"value_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_statement_lines_account_fkey"
      columns: ["organisation_id","organisation_bank_account_id"]
isOneToOne: false
      referencedRelation: "organisation_bank_accounts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "bank_statement_lines_duplicate_fkey"
      columns: ["organisation_id","duplicate_of_line_id"]
isOneToOne: false
      referencedRelation: "bank_statement_lines"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "bank_statement_lines_import_fkey"
      columns: ["organisation_id","import_id"]
isOneToOne: false
      referencedRelation: "bank_statement_imports"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "bank_statement_lines_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"bank_verification_decisions": {
                  Row: {
                    "created_at": string,"decided_by": string | null,"decision": string,"hold_ends_at": string | null,"id": string,"note": string | null,"notified_at": string | null,"organisation_id": string,"reminded_at": string | null,"verification_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"decided_by"?: string | null,"decision": string,"hold_ends_at"?: string | null,"id"?: string,"note"?: string | null,"notified_at"?: string | null,"organisation_id": string,"reminded_at"?: string | null,"verification_id": string
                  }
                  Update: {
                    "created_at"?: string,"decided_by"?: string | null,"decision"?: string,"hold_ends_at"?: string | null,"id"?: string,"note"?: string | null,"notified_at"?: string | null,"organisation_id"?: string,"reminded_at"?: string | null,"verification_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_verification_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bank_verification_decisions_verification_fkey"
      columns: ["organisation_id","verification_id"]
isOneToOne: false
      referencedRelation: "bank_verifications"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"bank_verification_files": {
                  Row: {
                    "created_at": string,"document_kind": string,"file_ext": string,"file_name": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string,"verification_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"document_kind": string,"file_ext": string,"file_name": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string,"verification_id": string
                  }
                  Update: {
                    "created_at"?: string,"document_kind"?: string,"file_ext"?: string,"file_name"?: string,"id"?: string,"mime_type"?: string,"organisation_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string,"uploaded_by"?: string,"verification_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_verification_files_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "bank_verification_files_verification_fkey"
      columns: ["organisation_id","verification_id"]
isOneToOne: false
      referencedRelation: "bank_verifications"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"bank_verification_uploads": {
                  Row: {
                    "created_at": string,"file_ext": string,"id": string,"organisation_id": string,"storage_path": string,"uploaded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"file_ext": string,"id"?: string,"organisation_id": string,"storage_path": string,"uploaded_by": string
                  }
                  Update: {
                    "created_at"?: string,"file_ext"?: string,"id"?: string,"organisation_id"?: string,"storage_path"?: string,"uploaded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_verification_uploads_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"bank_verifications": {
                  Row: {
                    "account_id": string,"account_last4": string,"account_name": string,"bank_name": string,"business_type": string,"company_legal_name": string | null,"company_match": string | null,"company_trading_name": string | null,"compared_account_name": string,"created_at": string,"document_company_match": string | null,"document_match": string,"document_name": string,"id": string,"lookup_account_name": string | null,"lookup_source": string | null,"lookup_status": string,"note": string | null,"organisation_id": string,"submitted_by": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "account_id": string,"account_last4": string,"account_name": string,"bank_name": string,"business_type": string,"company_legal_name"?: string | null,"company_match"?: string | null,"company_trading_name"?: string | null,"compared_account_name": string,"created_at"?: string,"document_company_match"?: string | null,"document_match": string,"document_name": string,"id"?: string,"lookup_account_name"?: string | null,"lookup_source"?: string | null,"lookup_status": string,"note"?: string | null,"organisation_id": string,"submitted_by": string,"version": number
                  }
                  Update: {
                    "account_id"?: string,"account_last4"?: string,"account_name"?: string,"bank_name"?: string,"business_type"?: string,"company_legal_name"?: string | null,"company_match"?: string | null,"company_trading_name"?: string | null,"compared_account_name"?: string,"created_at"?: string,"document_company_match"?: string | null,"document_match"?: string,"document_name"?: string,"id"?: string,"lookup_account_name"?: string | null,"lookup_source"?: string | null,"lookup_status"?: string,"note"?: string | null,"organisation_id"?: string,"submitted_by"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "bank_verifications_account_fkey"
      columns: ["organisation_id","account_id"]
isOneToOne: false
      referencedRelation: "organisation_bank_accounts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "bank_verifications_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"billing_sequences": {
                  Row: {
                    "created_at": string,"id": string,"kind": string,"next_value": number,"organisation_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"kind": string,"next_value": number,"organisation_id": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"kind"?: string,"next_value"?: number,"organisation_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "billing_sequences_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"billing_settings": {
                  Row: {
                    "accountant_confirmed_at": string | null,"accountant_confirmed_by": string | null,"accountant_note": string | null,"created_at": string,"credit_note_second_person_kobo": number | null,"currency": string,"id": string,"organisation_id": string,"reminder_cap": number,"reminder_days_after_due": (number)[],"reminder_days_before_due": number,"reminder_repeat_days": number,"reminders_enabled": boolean,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accountant_confirmed_at"?: string | null,"accountant_confirmed_by"?: string | null,"accountant_note"?: string | null,"created_at"?: string,"credit_note_second_person_kobo"?: number | null,"currency"?: string,"id"?: string,"organisation_id": string,"reminder_cap"?: number,"reminder_days_after_due"?: (number)[],"reminder_days_before_due"?: number,"reminder_repeat_days"?: number,"reminders_enabled"?: boolean,"updated_at"?: string
                  }
                  Update: {
                    "accountant_confirmed_at"?: string | null,"accountant_confirmed_by"?: string | null,"accountant_note"?: string | null,"created_at"?: string,"credit_note_second_person_kobo"?: number | null,"currency"?: string,"id"?: string,"organisation_id"?: string,"reminder_cap"?: number,"reminder_days_after_due"?: (number)[],"reminder_days_before_due"?: number,"reminder_repeat_days"?: number,"reminders_enabled"?: boolean,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "billing_settings_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: true
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"billing_write_offs": {
                  Row: {
                    "contract_id": string,"created_at": string,"created_by": string,"from_date": string,"id": string,"organisation_id": string,"post_id": string | null,"reason": string,"reverses_id": string | null,"to_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "contract_id": string,"created_at"?: string,"created_by": string,"from_date": string,"id"?: string,"organisation_id": string,"post_id"?: string | null,"reason": string,"reverses_id"?: string | null,"to_date": string
                  }
                  Update: {
                    "contract_id"?: string,"created_at"?: string,"created_by"?: string,"from_date"?: string,"id"?: string,"organisation_id"?: string,"post_id"?: string | null,"reason"?: string,"reverses_id"?: string | null,"to_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "billing_write_offs_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "billing_write_offs_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "billing_write_offs_post_fkey"
      columns: ["organisation_id","post_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "billing_write_offs_reverses_fkey"
      columns: ["organisation_id","reverses_id"]
isOneToOne: false
      referencedRelation: "billing_write_offs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"break_records": {
                  Row: {
                    "actor_id": string,"client_event_id": string | null,"created_at": string,"happened_at": string,"id": string,"in_punch_id": string | null,"kind": string,"line_id": string | null,"minutes": number | null,"organisation_id": string,"reason": string | null,"seq": number,"took": boolean | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string,"client_event_id"?: string | null,"created_at"?: string,"happened_at": string,"id"?: string,"in_punch_id"?: string | null,"kind": string,"line_id"?: string | null,"minutes"?: number | null,"organisation_id": string,"reason"?: string | null,"seq"?: never,"took"?: boolean | null,"worker_id": string
                  }
                  Update: {
                    "actor_id"?: string,"client_event_id"?: string | null,"created_at"?: string,"happened_at"?: string,"id"?: string,"in_punch_id"?: string | null,"kind"?: string,"line_id"?: string | null,"minutes"?: number | null,"organisation_id"?: string,"reason"?: string | null,"seq"?: never,"took"?: boolean | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "break_records_line_fkey"
      columns: ["organisation_id","line_id","worker_id"]
isOneToOne: false
      referencedRelation: "timesheet_lines"
      referencedColumns: ["organisation_id","id","worker_id"]
    },{
      foreignKeyName: "break_records_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "break_records_punch_fkey"
      columns: ["organisation_id","in_punch_id"]
isOneToOne: false
      referencedRelation: "punches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "break_records_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"certificate_files": {
                  Row: {
                    "created_at": string,"file_ext": string,"file_name": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"file_ext": string,"file_name": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"file_ext"?: string,"file_name"?: string,"id"?: string,"mime_type"?: string,"organisation_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string,"uploaded_by"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "certificate_files_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "certificate_files_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"certificate_reminders": {
                  Row: {
                    "certificate_id": string,"created_at": string,"id": string,"inbox_item_id": string,"organisation_id": string,"sent_by": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "certificate_id": string,"created_at"?: string,"id"?: string,"inbox_item_id": string,"organisation_id": string,"sent_by": string,"worker_id": string
                  }
                  Update: {
                    "certificate_id"?: string,"created_at"?: string,"id"?: string,"inbox_item_id"?: string,"organisation_id"?: string,"sent_by"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "certificate_reminders_certificate_fkey"
      columns: ["organisation_id","certificate_id"]
isOneToOne: false
      referencedRelation: "worker_certificates"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "certificate_reminders_item_fkey"
      columns: ["inbox_item_id"]
isOneToOne: false
      referencedRelation: "inbox_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "certificate_reminders_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "certificate_reminders_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"certificate_role_requirements": {
                  Row: {
                    "certificate_type_id": string,"created_at": string,"created_by": string | null,"id": string,"organisation_id": string,"role_key": string | null,"role_label": string
                  }
                  ComputedFields: never
                  Insert: {
                    "certificate_type_id": string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"organisation_id": string,"role_key"?: never,"role_label": string
                  }
                  Update: {
                    "certificate_type_id"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"organisation_id"?: string,"role_key"?: never,"role_label"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "certificate_role_requirements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "certificate_role_requirements_type_fkey"
      columns: ["organisation_id","certificate_type_id"]
isOneToOne: false
      referencedRelation: "certificate_types"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"certificate_types": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"name": string,"needs_file": boolean,"needs_number": boolean,"organisation_id": string,"sector": string,"status": string,"updated_at": string,"warn_days": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name": string,"needs_file"?: boolean,"needs_number"?: boolean,"organisation_id": string,"sector"?: string,"status"?: string,"updated_at"?: string,"warn_days"?: number
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name"?: string,"needs_file"?: boolean,"needs_number"?: boolean,"organisation_id"?: string,"sector"?: string,"status"?: string,"updated_at"?: string,"warn_days"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "certificate_types_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"chat_conversations": {
                  Row: {
                    "active_at": string,"created_at": string,"created_by": string | null,"id": string,"kind": string,"last_seq": number,"organisation_id": string,"source_id": string | null,"title": string | null,"user_high": string | null,"user_low": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "active_at"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"kind": string,"last_seq"?: number,"organisation_id": string,"source_id"?: string | null,"title"?: string | null,"user_high"?: string | null,"user_low"?: string | null
                  }
                  Update: {
                    "active_at"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"kind"?: string,"last_seq"?: number,"organisation_id"?: string,"source_id"?: string | null,"title"?: string | null,"user_high"?: string | null,"user_low"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "chat_conversations_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"chat_members": {
                  Row: {
                    "added_by": string | null,"conversation_id": string,"from_seq": number,"id": string,"joined_at": string,"left_at": string | null,"organisation_id": string,"removed_by": string | null,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "added_by"?: string | null,"conversation_id": string,"from_seq": number,"id"?: string,"joined_at"?: string,"left_at"?: string | null,"organisation_id": string,"removed_by"?: string | null,"user_id": string
                  }
                  Update: {
                    "added_by"?: string | null,"conversation_id"?: string,"from_seq"?: number,"id"?: string,"joined_at"?: string,"left_at"?: string | null,"organisation_id"?: string,"removed_by"?: string | null,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "chat_members_conversation_fkey"
      columns: ["organisation_id","conversation_id"]
isOneToOne: false
      referencedRelation: "chat_conversations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "chat_members_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"chat_messages": {
                  Row: {
                    "body": string | null,"client_key": string,"conversation_id": string,"created_at": string,"edited_at": string | null,"file_id": string | null,"id": string,"organisation_id": string,"removed_at": string | null,"reply_to_seq": number | null,"sender_user_id": string,"seq": number
                  }
                  ComputedFields: never
                  Insert: {
                    "body"?: string | null,"client_key": string,"conversation_id": string,"created_at"?: string,"edited_at"?: string | null,"file_id"?: string | null,"id"?: string,"organisation_id": string,"removed_at"?: string | null,"reply_to_seq"?: number | null,"sender_user_id": string,"seq": number
                  }
                  Update: {
                    "body"?: string | null,"client_key"?: string,"conversation_id"?: string,"created_at"?: string,"edited_at"?: string | null,"file_id"?: string | null,"id"?: string,"organisation_id"?: string,"removed_at"?: string | null,"reply_to_seq"?: number | null,"sender_user_id"?: string,"seq"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "chat_messages_conversation_fkey"
      columns: ["organisation_id","conversation_id"]
isOneToOne: false
      referencedRelation: "chat_conversations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "chat_messages_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"chat_mutes": {
                  Row: {
                    "conversation_id": string,"muted_at": string,"organisation_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "conversation_id": string,"muted_at"?: string,"organisation_id": string,"user_id": string
                  }
                  Update: {
                    "conversation_id"?: string,"muted_at"?: string,"organisation_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "chat_mutes_conversation_fkey"
      columns: ["organisation_id","conversation_id"]
isOneToOne: false
      referencedRelation: "chat_conversations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "chat_mutes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"chat_reads": {
                  Row: {
                    "conversation_id": string,"organisation_id": string,"read_at": string,"read_seq": number,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "conversation_id": string,"organisation_id": string,"read_at"?: string,"read_seq": number,"user_id": string
                  }
                  Update: {
                    "conversation_id"?: string,"organisation_id"?: string,"read_at"?: string,"read_seq"?: number,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "chat_reads_conversation_fkey"
      columns: ["organisation_id","conversation_id"]
isOneToOne: false
      referencedRelation: "chat_conversations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "chat_reads_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"checklist_template_tasks": {
                  Row: {
                    "check_kind": string | null,"document_type_id": string | null,"id": string,"manager_user_id": string | null,"offset_days": number,"organisation_id": string,"position": number,"responsible": string,"template_id": string,"title": string | null,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "check_kind"?: string | null,"document_type_id"?: string | null,"id"?: string,"manager_user_id"?: string | null,"offset_days": number,"organisation_id": string,"position": number,"responsible": string,"template_id": string,"title"?: string | null,"version": number
                  }
                  Update: {
                    "check_kind"?: string | null,"document_type_id"?: string | null,"id"?: string,"manager_user_id"?: string | null,"offset_days"?: number,"organisation_id"?: string,"position"?: number,"responsible"?: string,"template_id"?: string,"title"?: string | null,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "checklist_template_tasks_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "checklist_template_tasks_template_fkey"
      columns: ["organisation_id","template_id"]
isOneToOne: false
      referencedRelation: "checklist_templates"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "checklist_template_tasks_type_fkey"
      columns: ["organisation_id","document_type_id"]
isOneToOne: false
      referencedRelation: "document_types"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"checklist_templates": {
                  Row: {
                    "applies_to": string,"categories": (Database["public"]['Enums']["worker_category"])[],"created_at": string,"created_by": string,"department_ids": (string)[],"id": string,"kind": string,"name": string,"organisation_id": string,"status": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "applies_to"?: string,"categories"?: (Database["public"]['Enums']["worker_category"])[],"created_at"?: string,"created_by": string,"department_ids"?: (string)[],"id"?: string,"kind": string,"name": string,"organisation_id": string,"status"?: string,"updated_at"?: string,"version"?: number
                  }
                  Update: {
                    "applies_to"?: string,"categories"?: (Database["public"]['Enums']["worker_category"])[],"created_at"?: string,"created_by"?: string,"department_ids"?: (string)[],"id"?: string,"kind"?: string,"name"?: string,"organisation_id"?: string,"status"?: string,"updated_at"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "checklist_templates_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"client_contacts": {
                  Row: {
                    "client_id": string,"created_at": string,"created_by": string | null,"email": string,"id": string,"is_primary": boolean,"name": string,"organisation_id": string,"phone": string | null,"role": string,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"created_at"?: string,"created_by"?: string | null,"email": string,"id"?: string,"is_primary"?: boolean,"name": string,"organisation_id": string,"phone"?: string | null,"role": string,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "client_id"?: string,"created_at"?: string,"created_by"?: string | null,"email"?: string,"id"?: string,"is_primary"?: boolean,"name"?: string,"organisation_id"?: string,"phone"?: string | null,"role"?: string,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "client_contacts_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "client_contacts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"client_credit_entries": {
                  Row: {
                    "actor_id": string | null,"allocation_id": string | null,"amount_kobo": number,"client_id": string,"created_at": string,"credit_note_id": string | null,"currency": string,"id": string,"kind": string,"organisation_id": string,"payment_id": string | null,"reason": string | null,"refund_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"allocation_id"?: string | null,"amount_kobo": number,"client_id": string,"created_at"?: string,"credit_note_id"?: string | null,"currency"?: string,"id"?: string,"kind": string,"organisation_id": string,"payment_id"?: string | null,"reason"?: string | null,"refund_id"?: string | null
                  }
                  Update: {
                    "actor_id"?: string | null,"allocation_id"?: string | null,"amount_kobo"?: number,"client_id"?: string,"created_at"?: string,"credit_note_id"?: string | null,"currency"?: string,"id"?: string,"kind"?: string,"organisation_id"?: string,"payment_id"?: string | null,"reason"?: string | null,"refund_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "client_credit_entries_allocation_fkey"
      columns: ["organisation_id","allocation_id"]
isOneToOne: false
      referencedRelation: "payment_allocations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "client_credit_entries_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "client_credit_entries_credit_note_fkey"
      columns: ["organisation_id","credit_note_id"]
isOneToOne: false
      referencedRelation: "credit_notes"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "client_credit_entries_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "client_credit_entries_payment_fkey"
      columns: ["organisation_id","payment_id","client_id"]
isOneToOne: false
      referencedRelation: "payment_facts"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "client_credit_entries_payment_fkey"
      columns: ["organisation_id","payment_id","client_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "client_credit_entries_refund_fkey"
      columns: ["organisation_id","refund_id"]
isOneToOne: false
      referencedRelation: "client_credit_refunds"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"client_credit_refunds": {
                  Row: {
                    "amount_kobo": number,"client_id": string,"created_at": string,"currency": string,"id": string,"organisation_id": string,"paid_on": string,"reason": string | null,"recorded_by": string,"reference": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"client_id": string,"created_at"?: string,"currency"?: string,"id"?: string,"organisation_id": string,"paid_on": string,"reason"?: string | null,"recorded_by": string,"reference": string
                  }
                  Update: {
                    "amount_kobo"?: number,"client_id"?: string,"created_at"?: string,"currency"?: string,"id"?: string,"organisation_id"?: string,"paid_on"?: string,"reason"?: string | null,"recorded_by"?: string,"reference"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "client_credit_refunds_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "client_credit_refunds_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"clients": {
                  Row: {
                    "billing_address": string | null,"billing_terms_days": number | null,"created_at": string,"created_by": string | null,"deducts_wht": string,"id": string,"legal_name": string | null,"name": string,"notes": string | null,"organisation_id": string,"rc_number": string | null,"state": string | null,"status": string,"tin": string | null,"updated_at": string,"withholds_vat": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "billing_address"?: string | null,"billing_terms_days"?: number | null,"created_at"?: string,"created_by"?: string | null,"deducts_wht"?: string,"id"?: string,"legal_name"?: string | null,"name": string,"notes"?: string | null,"organisation_id": string,"rc_number"?: string | null,"state"?: string | null,"status"?: string,"tin"?: string | null,"updated_at"?: string,"withholds_vat"?: boolean
                  }
                  Update: {
                    "billing_address"?: string | null,"billing_terms_days"?: number | null,"created_at"?: string,"created_by"?: string | null,"deducts_wht"?: string,"id"?: string,"legal_name"?: string | null,"name"?: string,"notes"?: string | null,"organisation_id"?: string,"rc_number"?: string | null,"state"?: string | null,"status"?: string,"tin"?: string | null,"updated_at"?: string,"withholds_vat"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "clients_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"company_closures": {
                  Row: {
                    "cancelled_at": string | null,"cancelled_by": string | null,"closed_at": string,"closed_by": string | null,"closed_on": string,"deletion_due_on": string,"id": string,"organisation_id": string,"reason": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "cancelled_at"?: string | null,"cancelled_by"?: string | null,"closed_at"?: string,"closed_by"?: string | null,"closed_on": string,"deletion_due_on": string,"id"?: string,"organisation_id": string,"reason"?: string | null
                  }
                  Update: {
                    "cancelled_at"?: string | null,"cancelled_by"?: string | null,"closed_at"?: string,"closed_by"?: string | null,"closed_on"?: string,"deletion_due_on"?: string,"id"?: string,"organisation_id"?: string,"reason"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_closures_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"company_document_styles": {
                  Row: {
                    "accent_colour": string,"id": string,"main_colour": string,"organisation_id": string,"set_at": string,"set_by": string,"soft_colour": string,"style": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accent_colour": string,"id"?: string,"main_colour": string,"organisation_id": string,"set_at"?: string,"set_by": string,"soft_colour": string,"style": string
                  }
                  Update: {
                    "accent_colour"?: string,"id"?: string,"main_colour"?: string,"organisation_id"?: string,"set_at"?: string,"set_by"?: string,"soft_colour"?: string,"style"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_document_styles_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"company_setup_answers": {
                  Row: {
                    "created_at": string,"created_by": string,"has_clients": boolean | null,"id": string,"industry": string,"organisation_id": string,"runs_payroll": boolean,"sends_invoices": boolean,"staff_band": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"has_clients"?: boolean | null,"id"?: string,"industry": string,"organisation_id": string,"runs_payroll": boolean,"sends_invoices": boolean,"staff_band": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"has_clients"?: boolean | null,"id"?: string,"industry"?: string,"organisation_id"?: string,"runs_payroll"?: boolean,"sends_invoices"?: boolean,"staff_band"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_setup_answers_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"company_subscriptions": {
                  Row: {
                    "annual_end": string | null,"annual_start": string | null,"billing_anchor": string | null,"cancel_applied_at": string | null,"cancel_changes": number,"cancel_changes_on": string | null,"cancel_effective_on": string | null,"cancel_requested_at": string | null,"cancel_requested_by": string | null,"chosen_at": string | null,"chosen_by": string | null,"chosen_committed_workers": number | null,"chosen_cycle": string | null,"chosen_plan_code": string | null,"committed_workers": number | null,"created_at": string,"cycle": string,"discount_bps": number,"discount_reason": string | null,"id": string,"organisation_id": string,"period_end": string | null,"period_start": string | null,"plan_code": string,"status": string,"status_since": string,"trial_ends_on": string,"trial_extended_at": string | null,"trial_extended_by": string | null,"trial_started_on": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "annual_end"?: string | null,"annual_start"?: string | null,"billing_anchor"?: string | null,"cancel_applied_at"?: string | null,"cancel_changes"?: number,"cancel_changes_on"?: string | null,"cancel_effective_on"?: string | null,"cancel_requested_at"?: string | null,"cancel_requested_by"?: string | null,"chosen_at"?: string | null,"chosen_by"?: string | null,"chosen_committed_workers"?: number | null,"chosen_cycle"?: string | null,"chosen_plan_code"?: string | null,"committed_workers"?: number | null,"created_at"?: string,"cycle"?: string,"discount_bps"?: number,"discount_reason"?: string | null,"id"?: string,"organisation_id": string,"period_end"?: string | null,"period_start"?: string | null,"plan_code"?: string,"status"?: string,"status_since"?: string,"trial_ends_on": string,"trial_extended_at"?: string | null,"trial_extended_by"?: string | null,"trial_started_on": string,"updated_at"?: string
                  }
                  Update: {
                    "annual_end"?: string | null,"annual_start"?: string | null,"billing_anchor"?: string | null,"cancel_applied_at"?: string | null,"cancel_changes"?: number,"cancel_changes_on"?: string | null,"cancel_effective_on"?: string | null,"cancel_requested_at"?: string | null,"cancel_requested_by"?: string | null,"chosen_at"?: string | null,"chosen_by"?: string | null,"chosen_committed_workers"?: number | null,"chosen_cycle"?: string | null,"chosen_plan_code"?: string | null,"committed_workers"?: number | null,"created_at"?: string,"cycle"?: string,"discount_bps"?: number,"discount_reason"?: string | null,"id"?: string,"organisation_id"?: string,"period_end"?: string | null,"period_start"?: string | null,"plan_code"?: string,"status"?: string,"status_since"?: string,"trial_ends_on"?: string,"trial_extended_at"?: string | null,"trial_extended_by"?: string | null,"trial_started_on"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "company_subscriptions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: true
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"contract_changes": {
                  Row: {
                    "contract_id": string,"created_at": string,"created_by": string | null,"detail": NonNullable<Json>,"effective_on": string,"id": string,"kind": string,"organisation_id": string,"post_id": string | null,"reason": string | null,"site_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "contract_id": string,"created_at"?: string,"created_by"?: string | null,"detail"?: NonNullable<Json>,"effective_on": string,"id"?: string,"kind": string,"organisation_id": string,"post_id"?: string | null,"reason"?: string | null,"site_id"?: string | null
                  }
                  Update: {
                    "contract_id"?: string,"created_at"?: string,"created_by"?: string | null,"detail"?: NonNullable<Json>,"effective_on"?: string,"id"?: string,"kind"?: string,"organisation_id"?: string,"post_id"?: string | null,"reason"?: string | null,"site_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "contract_changes_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contract_changes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contract_changes_post_fkey"
      columns: ["organisation_id","post_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contract_changes_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"contract_documents": {
                  Row: {
                    "contract_id": string,"created_at": string,"file_deleted_at": string | null,"file_ext": string,"file_name": string,"id": string,"kind": string,"mime_type": string,"organisation_id": string,"removed_at": string | null,"removed_by": string | null,"removed_reason": string | null,"sha256": string | null,"size_bytes": number | null,"status": string,"storage_path": string,"title": string,"updated_at": string,"uploaded_at": string | null,"uploaded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "contract_id": string,"created_at"?: string,"file_deleted_at"?: string | null,"file_ext": string,"file_name": string,"id"?: string,"kind": string,"mime_type": string,"organisation_id": string,"removed_at"?: string | null,"removed_by"?: string | null,"removed_reason"?: string | null,"sha256"?: string | null,"size_bytes"?: number | null,"status"?: string,"storage_path"?: string,"title": string,"updated_at"?: string,"uploaded_at"?: string | null,"uploaded_by"?: string
                  }
                  Update: {
                    "contract_id"?: string,"created_at"?: string,"file_deleted_at"?: string | null,"file_ext"?: string,"file_name"?: string,"id"?: string,"kind"?: string,"mime_type"?: string,"organisation_id"?: string,"removed_at"?: string | null,"removed_by"?: string | null,"removed_reason"?: string | null,"sha256"?: string | null,"size_bytes"?: number | null,"status"?: string,"storage_path"?: string,"title"?: string,"updated_at"?: string,"uploaded_at"?: string | null,"uploaded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "contract_documents_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contract_documents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"contract_rebill_terms": {
                  Row: {
                    "contract_id": string,"created_at": string,"created_by": string,"effective_from": string,"id": string,"markup_bps": number,"organisation_id": string,"reason": string,"rebill_materials": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "contract_id": string,"created_at"?: string,"created_by": string,"effective_from": string,"id"?: string,"markup_bps": number,"organisation_id": string,"reason": string,"rebill_materials"?: boolean
                  }
                  Update: {
                    "contract_id"?: string,"created_at"?: string,"created_by"?: string,"effective_from"?: string,"id"?: string,"markup_bps"?: number,"organisation_id"?: string,"reason"?: string,"rebill_materials"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "contract_rebill_terms_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contract_rebill_terms_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"contract_sites": {
                  Row: {
                    "contract_id": string,"created_at": string,"created_by": string | null,"id": string,"is_placeholder": boolean,"organisation_id": string,"site_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "contract_id": string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"is_placeholder"?: boolean,"organisation_id": string,"site_id": string
                  }
                  Update: {
                    "contract_id"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"is_placeholder"?: boolean,"organisation_id"?: string,"site_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "contract_sites_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contract_sites_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contract_sites_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"contractor_bank_changes": {
                  Row: {
                    "account_name": string,"account_number_enc": string,"account_number_last4": string,"applies_after": string | null,"bank_code": string,"bank_name": string,"contractor_id": string,"decided_at": string | null,"decided_by": string | null,"decision_note": string | null,"id": string,"organisation_id": string,"reason": string | null,"requested_at": string,"requested_by": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_name": string,"account_number_enc": string,"account_number_last4": string,"applies_after"?: string | null,"bank_code": string,"bank_name": string,"contractor_id": string,"decided_at"?: string | null,"decided_by"?: string | null,"decision_note"?: string | null,"id"?: string,"organisation_id": string,"reason"?: string | null,"requested_at"?: string,"requested_by": string,"status"?: string
                  }
                  Update: {
                    "account_name"?: string,"account_number_enc"?: string,"account_number_last4"?: string,"applies_after"?: string | null,"bank_code"?: string,"bank_name"?: string,"contractor_id"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"decision_note"?: string | null,"id"?: string,"organisation_id"?: string,"reason"?: string | null,"requested_at"?: string,"requested_by"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "contractor_bank_changes_organisation_id_contractor_id_fkey"
      columns: ["organisation_id","contractor_id"]
isOneToOne: false
      referencedRelation: "contractors"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contractor_bank_changes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"contractor_batches": {
                  Row: {
                    "bank_format": string,"file_path": string,"file_sha256": string,"first_downloaded_at": string | null,"id": string,"made_at": string,"made_by": string,"organisation_id": string,"paid_by": string | null,"paid_on": string | null,"payment_count": number,"status": string,"total_net_kobo": number,"void_reason": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "bank_format": string,"file_path": string,"file_sha256": string,"first_downloaded_at"?: string | null,"id": string,"made_at"?: string,"made_by": string,"organisation_id": string,"paid_by"?: string | null,"paid_on"?: string | null,"payment_count": number,"status"?: string,"total_net_kobo": number,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "bank_format"?: string,"file_path"?: string,"file_sha256"?: string,"first_downloaded_at"?: string | null,"id"?: string,"made_at"?: string,"made_by"?: string,"organisation_id"?: string,"paid_by"?: string | null,"paid_on"?: string | null,"payment_count"?: number,"status"?: string,"total_net_kobo"?: number,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "contractor_batches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"contractor_payment_bounces": {
                  Row: {
                    "id": string,"organisation_id": string,"payment_id": string,"reason": string,"recorded_at": string,"recorded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"organisation_id": string,"payment_id": string,"reason": string,"recorded_at"?: string,"recorded_by": string
                  }
                  Update: {
                    "id"?: string,"organisation_id"?: string,"payment_id"?: string,"reason"?: string,"recorded_at"?: string,"recorded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "contractor_payment_bounces_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "contractor_payment_bounces_organisation_id_payment_id_fkey"
      columns: ["organisation_id","payment_id"]
isOneToOne: false
      referencedRelation: "contractor_payments"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"contractor_payments": {
                  Row: {
                    "authority": string,"bank_change_id": string | null,"batch_id": string | null,"contractor_id": string,"created_at": string,"created_by": string,"currency": string,"decided_at": string | null,"decided_by": string | null,"decision_note": string | null,"description": string,"gross_kobo": number,"id": string,"net_kobo": number,"organisation_id": string,"paid_on": string | null,"pay_on": string,"payee_name": string,"payee_tin": string | null,"service": string,"status": string,"vat_kobo": number,"wht_kobo": number,"wht_rate_bps": number
                  }
                  ComputedFields: never
                  Insert: {
                    "authority": string,"bank_change_id"?: string | null,"batch_id"?: string | null,"contractor_id": string,"created_at"?: string,"created_by": string,"currency"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"decision_note"?: string | null,"description": string,"gross_kobo": number,"id"?: string,"net_kobo": number,"organisation_id": string,"paid_on"?: string | null,"pay_on": string,"payee_name": string,"payee_tin"?: string | null,"service": string,"status"?: string,"vat_kobo"?: number,"wht_kobo": number,"wht_rate_bps": number
                  }
                  Update: {
                    "authority"?: string,"bank_change_id"?: string | null,"batch_id"?: string | null,"contractor_id"?: string,"created_at"?: string,"created_by"?: string,"currency"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"decision_note"?: string | null,"description"?: string,"gross_kobo"?: number,"id"?: string,"net_kobo"?: number,"organisation_id"?: string,"paid_on"?: string | null,"pay_on"?: string,"payee_name"?: string,"payee_tin"?: string | null,"service"?: string,"status"?: string,"vat_kobo"?: number,"wht_kobo"?: number,"wht_rate_bps"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "contractor_payments_organisation_id_bank_change_id_fkey"
      columns: ["organisation_id","bank_change_id"]
isOneToOne: false
      referencedRelation: "contractor_bank_changes"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contractor_payments_organisation_id_batch_id_fkey"
      columns: ["organisation_id","batch_id"]
isOneToOne: false
      referencedRelation: "contractor_batches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contractor_payments_organisation_id_contractor_id_fkey"
      columns: ["organisation_id","contractor_id"]
isOneToOne: false
      referencedRelation: "contractors"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contractor_payments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"contractors": {
                  Row: {
                    "archived_at": string | null,"created_at": string,"id": string,"kind": string,"name": string,"organisation_id": string,"residence_state": string | null,"resident": boolean,"tin": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"created_at"?: string,"id"?: string,"kind": string,"name": string,"organisation_id": string,"residence_state"?: string | null,"resident"?: boolean,"tin"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "archived_at"?: string | null,"created_at"?: string,"id"?: string,"kind"?: string,"name"?: string,"organisation_id"?: string,"residence_state"?: string | null,"resident"?: boolean,"tin"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "contractors_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"contracts": {
                  Row: {
                    "activated_at": string | null,"activated_by": string | null,"billing_frequency": string,"billing_terms_days": number | null,"client_id": string,"created_at": string,"created_by": string | null,"end_date": string | null,"end_reason": string | null,"ended_at": string | null,"go_live_date": string | null,"id": string,"name": string,"organisation_id": string,"reference": string,"sla": NonNullable<Json>,"start_date": string,"started_without_rates": boolean,"status": string,"type": string,"updated_at": string,"vat_applies": boolean,"vat_off_basis": string | null,"vat_off_note": string | null,"vat_reference": string | null,"vat_treatment": string
                  }
                  ComputedFields: never
                  Insert: {
                    "activated_at"?: string | null,"activated_by"?: string | null,"billing_frequency"?: string,"billing_terms_days"?: number | null,"client_id": string,"created_at"?: string,"created_by"?: string | null,"end_date"?: string | null,"end_reason"?: string | null,"ended_at"?: string | null,"go_live_date"?: string | null,"id"?: string,"name": string,"organisation_id": string,"reference": string,"sla"?: NonNullable<Json>,"start_date": string,"started_without_rates"?: boolean,"status"?: string,"type": string,"updated_at"?: string,"vat_applies": boolean,"vat_off_basis"?: string | null,"vat_off_note"?: string | null,"vat_reference"?: string | null,"vat_treatment"?: string
                  }
                  Update: {
                    "activated_at"?: string | null,"activated_by"?: string | null,"billing_frequency"?: string,"billing_terms_days"?: number | null,"client_id"?: string,"created_at"?: string,"created_by"?: string | null,"end_date"?: string | null,"end_reason"?: string | null,"ended_at"?: string | null,"go_live_date"?: string | null,"id"?: string,"name"?: string,"organisation_id"?: string,"reference"?: string,"sla"?: NonNullable<Json>,"start_date"?: string,"started_without_rates"?: boolean,"status"?: string,"type"?: string,"updated_at"?: string,"vat_applies"?: boolean,"vat_off_basis"?: string | null,"vat_off_note"?: string | null,"vat_reference"?: string | null,"vat_treatment"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "contracts_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "contracts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"cost_categories": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"kind": string,"name": string,"organisation_id": string,"sector": string | null,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"kind": string,"name": string,"organisation_id": string,"sector"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"kind"?: string,"name"?: string,"organisation_id"?: string,"sector"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cost_categories_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"cost_entries": {
                  Row: {
                    "amount_kobo": number,"category_id": string,"client_id": string | null,"contract_id": string | null,"created_at": string,"created_by": string,"currency": string,"description": string,"end_month": string | null,"entry_date": string,"evidence_file_id": string | null,"id": string,"organisation_id": string,"project_id": string | null,"reason": string | null,"rebillable": boolean,"reverses_id": string | null,"schedule": string,"site_id": string | null,"spread_months": number | null,"start_month": string,"tag_kind": string,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"category_id": string,"client_id"?: string | null,"contract_id"?: string | null,"created_at"?: string,"created_by": string,"currency"?: string,"description": string,"end_month"?: string | null,"entry_date": string,"evidence_file_id"?: string | null,"id"?: string,"organisation_id": string,"project_id"?: string | null,"reason"?: string | null,"rebillable"?: boolean,"reverses_id"?: string | null,"schedule": string,"site_id"?: string | null,"spread_months"?: number | null,"start_month": string,"tag_kind": string,"worker_id"?: string | null
                  }
                  Update: {
                    "amount_kobo"?: number,"category_id"?: string,"client_id"?: string | null,"contract_id"?: string | null,"created_at"?: string,"created_by"?: string,"currency"?: string,"description"?: string,"end_month"?: string | null,"entry_date"?: string,"evidence_file_id"?: string | null,"id"?: string,"organisation_id"?: string,"project_id"?: string | null,"reason"?: string | null,"rebillable"?: boolean,"reverses_id"?: string | null,"schedule"?: string,"site_id"?: string | null,"spread_months"?: number | null,"start_month"?: string,"tag_kind"?: string,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "cost_entries_category_fkey"
      columns: ["organisation_id","category_id"]
isOneToOne: false
      referencedRelation: "cost_categories"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "cost_entries_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "cost_entries_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "cost_entries_evidence_fkey"
      columns: ["organisation_id","evidence_file_id"]
isOneToOne: false
      referencedRelation: "cost_evidence_files"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "cost_entries_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cost_entries_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "cost_entries_reverses_fkey"
      columns: ["organisation_id","reverses_id"]
isOneToOne: false
      referencedRelation: "cost_entries"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "cost_entries_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "cost_entries_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"cost_evidence_files": {
                  Row: {
                    "created_at": string,"file_ext": string,"file_name": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"file_ext": string,"file_name": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string
                  }
                  Update: {
                    "created_at"?: string,"file_ext"?: string,"file_name"?: string,"id"?: string,"mime_type"?: string,"organisation_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string,"uploaded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cost_evidence_files_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"cost_evidence_uploads": {
                  Row: {
                    "created_at": string,"file_ext": string,"id": string,"organisation_id": string,"storage_path": string,"uploaded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"file_ext": string,"id"?: string,"organisation_id": string,"storage_path": string,"uploaded_by": string
                  }
                  Update: {
                    "created_at"?: string,"file_ext"?: string,"id"?: string,"organisation_id"?: string,"storage_path"?: string,"uploaded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cost_evidence_uploads_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"cost_grants": {
                  Row: {
                    "created_at": string,"created_by": string,"id": string,"name": string,"organisation_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"id"?: string,"name": string,"organisation_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"id"?: string,"name"?: string,"organisation_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cost_grants_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"credit_note_documents": {
                  Row: {
                    "credit_note_id": string,"id": string,"made_at": string,"made_by": string | null,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  ComputedFields: never
                  Insert: {
                    "credit_note_id": string,"id"?: string,"made_at"?: string,"made_by"?: string | null,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  Update: {
                    "credit_note_id"?: string,"id"?: string,"made_at"?: string,"made_by"?: string | null,"organisation_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "credit_note_documents_note_fkey"
      columns: ["organisation_id","credit_note_id"]
isOneToOne: false
      referencedRelation: "credit_notes"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "credit_note_documents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"credit_note_lines": {
                  Row: {
                    "amount_kobo": number,"bill_again": boolean,"created_at": string,"credit_note_id": string,"currency": string,"expected_wht_kobo": number,"id": string,"invoice_id": string,"invoice_line_id": string,"organisation_id": string,"position": number,"vatable": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"bill_again"?: boolean,"created_at"?: string,"credit_note_id": string,"currency"?: string,"expected_wht_kobo": number,"id"?: string,"invoice_id": string,"invoice_line_id": string,"organisation_id": string,"position": number,"vatable": boolean
                  }
                  Update: {
                    "amount_kobo"?: number,"bill_again"?: boolean,"created_at"?: string,"credit_note_id"?: string,"currency"?: string,"expected_wht_kobo"?: number,"id"?: string,"invoice_id"?: string,"invoice_line_id"?: string,"organisation_id"?: string,"position"?: number,"vatable"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "credit_note_lines_invoice_line_fkey"
      columns: ["organisation_id","invoice_id","invoice_line_id"]
isOneToOne: false
      referencedRelation: "invoice_lines"
      referencedColumns: ["organisation_id","invoice_id","id"]
    },{
      foreignKeyName: "credit_note_lines_note_fkey"
      columns: ["organisation_id","credit_note_id"]
isOneToOne: false
      referencedRelation: "credit_notes"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "credit_note_lines_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"credit_notes": {
                  Row: {
                    "client_id": string,"created_at": string,"created_by": string,"currency": string,"expected_vat_withheld_kobo": number,"expected_wht_kobo": number,"id": string,"invoice_id": string,"issue_date": string,"number": string,"number_value": number,"organisation_id": string,"outstanding_before_kobo": number,"reason": string,"subtotal_kobo": number,"to_credit_kobo": number,"total_kobo": number,"vat_kept_kobo": number,"vat_kobo": number,"vat_rate_bps": number,"vatable_kobo": number,"wht_kept_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"created_at"?: string,"created_by": string,"currency"?: string,"expected_vat_withheld_kobo": number,"expected_wht_kobo": number,"id"?: string,"invoice_id": string,"issue_date": string,"number": string,"number_value": number,"organisation_id": string,"outstanding_before_kobo": number,"reason": string,"subtotal_kobo": number,"to_credit_kobo"?: number,"total_kobo": number,"vat_kept_kobo"?: number,"vat_kobo": number,"vat_rate_bps": number,"vatable_kobo": number,"wht_kept_kobo"?: number
                  }
                  Update: {
                    "client_id"?: string,"created_at"?: string,"created_by"?: string,"currency"?: string,"expected_vat_withheld_kobo"?: number,"expected_wht_kobo"?: number,"id"?: string,"invoice_id"?: string,"issue_date"?: string,"number"?: string,"number_value"?: number,"organisation_id"?: string,"outstanding_before_kobo"?: number,"reason"?: string,"subtotal_kobo"?: number,"to_credit_kobo"?: number,"total_kobo"?: number,"vat_kept_kobo"?: number,"vat_kobo"?: number,"vat_rate_bps"?: number,"vatable_kobo"?: number,"wht_kept_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "credit_notes_invoice_fkey"
      columns: ["organisation_id","invoice_id","client_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "credit_notes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"credit_refund_matches": {
                  Row: {
                    "created_at": string,"id": string,"matched_by": string,"organisation_id": string,"refund_id": string,"statement_line_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"matched_by": string,"organisation_id": string,"refund_id": string,"statement_line_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"matched_by"?: string,"organisation_id"?: string,"refund_id"?: string,"statement_line_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "credit_refund_matches_line_fkey"
      columns: ["organisation_id","statement_line_id"]
isOneToOne: false
      referencedRelation: "bank_statement_lines"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "credit_refund_matches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "credit_refund_matches_refund_fkey"
      columns: ["organisation_id","refund_id"]
isOneToOne: false
      referencedRelation: "client_credit_refunds"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"crew_punch_batches": {
                  Row: {
                    "accuracy_m": number | null,"client_batch_id": string,"created_at": string,"device_time": string,"distance_m": number | null,"geofence_result": string,"id": string,"kind": string,"organisation_id": string,"payload_hash": string,"photo_deleted_at": string | null,"photo_expected": boolean,"photo_path": string | null,"photo_uploaded_at": string | null,"received_at": string,"recorded_at": string,"recorded_by_user": string,"site_id": string,"supervisor_worker_id": string | null,"time_source": string,"worker_count": number
                  }
                  ComputedFields: never
                  Insert: {
                    "accuracy_m"?: number | null,"client_batch_id": string,"created_at"?: string,"device_time": string,"distance_m"?: number | null,"geofence_result": string,"id"?: string,"kind": string,"organisation_id": string,"payload_hash": string,"photo_deleted_at"?: string | null,"photo_expected"?: boolean,"photo_path"?: string | null,"photo_uploaded_at"?: string | null,"received_at"?: string,"recorded_at": string,"recorded_by_user": string,"site_id": string,"supervisor_worker_id"?: string | null,"time_source": string,"worker_count": number
                  }
                  Update: {
                    "accuracy_m"?: number | null,"client_batch_id"?: string,"created_at"?: string,"device_time"?: string,"distance_m"?: number | null,"geofence_result"?: string,"id"?: string,"kind"?: string,"organisation_id"?: string,"payload_hash"?: string,"photo_deleted_at"?: string | null,"photo_expected"?: boolean,"photo_path"?: string | null,"photo_uploaded_at"?: string | null,"received_at"?: string,"recorded_at"?: string,"recorded_by_user"?: string,"site_id"?: string,"supervisor_worker_id"?: string | null,"time_source"?: string,"worker_count"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "crew_punch_batches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "crew_punch_batches_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "crew_punch_batches_supervisor_fkey"
      columns: ["organisation_id","supervisor_worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"custom_roles": {
                  Row: {
                    "archived_at": string | null,"areas": (string)[],"created_at": string,"created_by": string | null,"id": string,"lira_enabled": boolean,"name": string,"organisation_id": string,"packs": (Database["public"]['Enums']["membership_role"])[],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"areas"?: (string)[],"created_at"?: string,"created_by"?: string | null,"id"?: string,"lira_enabled"?: boolean,"name": string,"organisation_id": string,"packs": (Database["public"]['Enums']["membership_role"])[],"updated_at"?: string
                  }
                  Update: {
                    "archived_at"?: string | null,"areas"?: (string)[],"created_at"?: string,"created_by"?: string | null,"id"?: string,"lira_enabled"?: boolean,"name"?: string,"organisation_id"?: string,"packs"?: (Database["public"]['Enums']["membership_role"])[],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "custom_roles_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"data_exports": {
                  Row: {
                    "built_at": string,"built_by": string,"id": string,"kind": string,"organisation_id": string,"part": string | null,"request_id": string | null,"with_files": boolean,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "built_at"?: string,"built_by": string,"id"?: string,"kind": string,"organisation_id": string,"part"?: string | null,"request_id"?: string | null,"with_files"?: boolean,"worker_id"?: string | null
                  }
                  Update: {
                    "built_at"?: string,"built_by"?: string,"id"?: string,"kind"?: string,"organisation_id"?: string,"part"?: string | null,"request_id"?: string | null,"with_files"?: boolean,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "data_exports_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "data_exports_request_fkey"
      columns: ["organisation_id","request_id"]
isOneToOne: false
      referencedRelation: "worker_data_requests"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "data_exports_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"departments": {
                  Row: {
                    "created_at": string,"created_by": string | null,"head_worker_id": string | null,"id": string,"name": string,"organisation_id": string,"parent_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"head_worker_id"?: string | null,"id"?: string,"name": string,"organisation_id": string,"parent_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"head_worker_id"?: string | null,"id"?: string,"name"?: string,"organisation_id"?: string,"parent_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "departments_head_worker_fkey"
      columns: ["organisation_id","head_worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "departments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "departments_parent_fkey"
      columns: ["organisation_id","parent_id"]
isOneToOne: false
      referencedRelation: "departments"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"document_expiry_reminders": {
                  Row: {
                    "created_at": string,"document_id": string,"id": string,"inbox_item_id": string,"organisation_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"document_id": string,"id"?: string,"inbox_item_id": string,"organisation_id": string
                  }
                  Update: {
                    "created_at"?: string,"document_id"?: string,"id"?: string,"inbox_item_id"?: string,"organisation_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "document_expiry_reminders_document_fkey"
      columns: ["organisation_id","document_id"]
isOneToOne: false
      referencedRelation: "worker_documents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "document_expiry_reminders_inbox_item_id_fkey"
      columns: ["inbox_item_id"]
isOneToOne: false
      referencedRelation: "inbox_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "document_expiry_reminders_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"document_types": {
                  Row: {
                    "created_at": string,"created_by": string,"for_letters": boolean,"hr_only": boolean,"id": string,"manager_reads": boolean,"name": string,"needs_expiry": boolean,"organisation_id": string,"required_categories": (Database["public"]['Enums']["worker_category"])[],"required_department_ids": (string)[],"required_of": string,"restricted": boolean,"status": string,"updated_at": string,"warn_days": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"for_letters"?: boolean,"hr_only"?: boolean,"id"?: string,"manager_reads"?: boolean,"name": string,"needs_expiry"?: boolean,"organisation_id": string,"required_categories"?: (Database["public"]['Enums']["worker_category"])[],"required_department_ids"?: (string)[],"required_of"?: string,"restricted"?: boolean,"status"?: string,"updated_at"?: string,"warn_days"?: number
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"for_letters"?: boolean,"hr_only"?: boolean,"id"?: string,"manager_reads"?: boolean,"name"?: string,"needs_expiry"?: boolean,"organisation_id"?: string,"required_categories"?: (Database["public"]['Enums']["worker_category"])[],"required_department_ids"?: (string)[],"required_of"?: string,"restricted"?: boolean,"status"?: string,"updated_at"?: string,"warn_days"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "document_types_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"dpa_acceptances": {
                  Row: {
                    "accepted_at": string,"accepted_by": string,"document_version": string,"id": string,"organisation_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string,"accepted_by": string,"document_version": string,"id"?: string,"organisation_id": string
                  }
                  Update: {
                    "accepted_at"?: string,"accepted_by"?: string,"document_version"?: string,"id"?: string,"organisation_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "dpa_acceptances_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"equipment_confirmations": {
                  Row: {
                    "answer": string,"created_at": string,"document_id": string | null,"how": string,"id": string,"item_label": string,"kind_id": string,"movement_id": string,"note": string | null,"organisation_id": string,"recorded_by": string,"worker_id": string,"wrong_reason": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "answer": string,"created_at"?: string,"document_id"?: string | null,"how": string,"id"?: string,"item_label": string,"kind_id": string,"movement_id": string,"note"?: string | null,"organisation_id": string,"recorded_by": string,"worker_id": string,"wrong_reason"?: string | null
                  }
                  Update: {
                    "answer"?: string,"created_at"?: string,"document_id"?: string | null,"how"?: string,"id"?: string,"item_label"?: string,"kind_id"?: string,"movement_id"?: string,"note"?: string | null,"organisation_id"?: string,"recorded_by"?: string,"worker_id"?: string,"wrong_reason"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "equipment_confirmations_document_fkey"
      columns: ["organisation_id","document_id"]
isOneToOne: false
      referencedRelation: "worker_documents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "equipment_confirmations_kind_fkey"
      columns: ["organisation_id","kind_id"]
isOneToOne: false
      referencedRelation: "equipment_kinds"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "equipment_confirmations_movement_fkey"
      columns: ["organisation_id","movement_id"]
isOneToOne: false
      referencedRelation: "equipment_movements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "equipment_confirmations_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "equipment_confirmations_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"equipment_items": {
                  Row: {
                    "condition": string,"counted": boolean,"created_at": string,"created_by": string,"id": string,"kind_id": string,"name": string | null,"organisation_id": string,"stopped": boolean,"tag": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "condition"?: string,"counted": boolean,"created_at"?: string,"created_by": string,"id"?: string,"kind_id": string,"name"?: string | null,"organisation_id": string,"stopped"?: boolean,"tag"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "condition"?: string,"counted"?: boolean,"created_at"?: string,"created_by"?: string,"id"?: string,"kind_id"?: string,"name"?: string | null,"organisation_id"?: string,"stopped"?: boolean,"tag"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "equipment_items_kind_fkey"
      columns: ["organisation_id","kind_id","counted"]
isOneToOne: false
      referencedRelation: "equipment_kinds"
      referencedColumns: ["organisation_id","id","counted"]
    },{
      foreignKeyName: "equipment_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"equipment_kinds": {
                  Row: {
                    "counted": boolean,"created_at": string,"created_by": string,"id": string,"name": string,"organisation_id": string,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "counted"?: boolean,"created_at"?: string,"created_by": string,"id"?: string,"name": string,"organisation_id": string,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "counted"?: boolean,"created_at"?: string,"created_by"?: string,"id"?: string,"name"?: string,"organisation_id"?: string,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "equipment_kinds_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"equipment_movements": {
                  Row: {
                    "condition": string,"corrects_id": string | null,"created_at": string,"happened_on": string,"held": number,"id": string,"item_id": string,"item_label": string,"kind": string,"organisation_id": string,"quantity": number,"reason": string | null,"recorded_by": string,"request_id": string,"seq": number,"since_seq": number | null,"site_id": string | null,"stands_seq": number | null,"state": string,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "condition": string,"corrects_id"?: string | null,"created_at"?: string,"happened_on": string,"held": number,"id"?: string,"item_id": string,"item_label": string,"kind": string,"organisation_id": string,"quantity"?: number,"reason"?: string | null,"recorded_by": string,"request_id": string,"seq": number,"since_seq"?: number | null,"site_id"?: string | null,"stands_seq"?: number | null,"state": string,"worker_id"?: string | null
                  }
                  Update: {
                    "condition"?: string,"corrects_id"?: string | null,"created_at"?: string,"happened_on"?: string,"held"?: number,"id"?: string,"item_id"?: string,"item_label"?: string,"kind"?: string,"organisation_id"?: string,"quantity"?: number,"reason"?: string | null,"recorded_by"?: string,"request_id"?: string,"seq"?: number,"since_seq"?: number | null,"site_id"?: string | null,"stands_seq"?: number | null,"state"?: string,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "equipment_movements_corrects_fkey"
      columns: ["organisation_id","corrects_id"]
isOneToOne: false
      referencedRelation: "equipment_movements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "equipment_movements_item_fkey"
      columns: ["organisation_id","item_id"]
isOneToOne: false
      referencedRelation: "equipment_items"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "equipment_movements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "equipment_movements_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "equipment_movements_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"equipment_values": {
                  Row: {
                    "currency": string,"item_id": string,"organisation_id": string,"set_by": string,"updated_at": string,"value_kobo": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "currency"?: string,"item_id": string,"organisation_id": string,"set_by": string,"updated_at"?: string,"value_kobo"?: number | null
                  }
                  Update: {
                    "currency"?: string,"item_id"?: string,"organisation_id"?: string,"set_by"?: string,"updated_at"?: string,"value_kobo"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "equipment_values_item_fkey"
      columns: ["organisation_id","item_id"]
isOneToOne: false
      referencedRelation: "equipment_items"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "equipment_values_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"expense_claim_decisions": {
                  Row: {
                    "business_confirmed": boolean,"claim_id": string,"cost_entry_id": string | null,"created_at": string,"decided_by": string,"decision": string,"id": string,"organisation_id": string,"reason": string | null,"seq": number,"step": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "business_confirmed"?: boolean,"claim_id": string,"cost_entry_id"?: string | null,"created_at"?: string,"decided_by": string,"decision": string,"id"?: string,"organisation_id": string,"reason"?: string | null,"seq": number,"step": string,"worker_id": string
                  }
                  Update: {
                    "business_confirmed"?: boolean,"claim_id"?: string,"cost_entry_id"?: string | null,"created_at"?: string,"decided_by"?: string,"decision"?: string,"id"?: string,"organisation_id"?: string,"reason"?: string | null,"seq"?: number,"step"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_claim_decisions_claim_fkey"
      columns: ["organisation_id","claim_id"]
isOneToOne: false
      referencedRelation: "expense_claims"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "expense_claim_decisions_cost_fkey"
      columns: ["organisation_id","cost_entry_id"]
isOneToOne: false
      referencedRelation: "cost_entries"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "expense_claim_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expense_claim_decisions_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"expense_claims": {
                  Row: {
                    "amount_kobo": number,"category": string,"created_at": string,"currency": string,"extra_step_id": string | null,"id": string,"needs_finance": boolean,"note": string,"organisation_id": string,"receipt_id": string,"replaces_id": string | null,"site_id": string | null,"spent_on": string,"submitted_by": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"category": string,"created_at"?: string,"currency"?: string,"extra_step_id"?: string | null,"id"?: string,"needs_finance": boolean,"note": string,"organisation_id": string,"receipt_id": string,"replaces_id"?: string | null,"site_id"?: string | null,"spent_on": string,"submitted_by": string,"worker_id": string
                  }
                  Update: {
                    "amount_kobo"?: number,"category"?: string,"created_at"?: string,"currency"?: string,"extra_step_id"?: string | null,"id"?: string,"needs_finance"?: boolean,"note"?: string,"organisation_id"?: string,"receipt_id"?: string,"replaces_id"?: string | null,"site_id"?: string | null,"spent_on"?: string,"submitted_by"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_claims_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expense_claims_receipt_fkey"
      columns: ["organisation_id","receipt_id"]
isOneToOne: false
      referencedRelation: "expense_receipts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "expense_claims_replaces_fkey"
      columns: ["organisation_id","replaces_id"]
isOneToOne: false
      referencedRelation: "expense_claims"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "expense_claims_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "expense_claims_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"expense_receipts": {
                  Row: {
                    "created_at": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"mime_type"?: string,"organisation_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string,"uploaded_by"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_receipts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "expense_receipts_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"expense_settings": {
                  Row: {
                    "created_at": string,"currency": string,"enabled": boolean,"finance_limit_kobo": number,"id": string,"organisation_id": string,"seq": number,"set_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"currency"?: string,"enabled": boolean,"finance_limit_kobo": number,"id"?: string,"organisation_id": string,"seq": number,"set_by": string
                  }
                  Update: {
                    "created_at"?: string,"currency"?: string,"enabled"?: boolean,"finance_limit_kobo"?: number,"id"?: string,"organisation_id"?: string,"seq"?: number,"set_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "expense_settings_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"goal_updates": {
                  Row: {
                    "goal_id": string,"id": string,"note": string | null,"organisation_id": string,"progress": number,"recorded_at": string,"recorded_by": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "goal_id": string,"id"?: string,"note"?: string | null,"organisation_id": string,"progress": number,"recorded_at"?: string,"recorded_by": string,"worker_id": string
                  }
                  Update: {
                    "goal_id"?: string,"id"?: string,"note"?: string | null,"organisation_id"?: string,"progress"?: number,"recorded_at"?: string,"recorded_by"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "goal_updates_goal_fkey"
      columns: ["organisation_id","goal_id","worker_id"]
isOneToOne: false
      referencedRelation: "goals"
      referencedColumns: ["organisation_id","id","worker_id"]
    },{
      foreignKeyName: "goal_updates_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "goal_updates_worker_fk"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"goals": {
                  Row: {
                    "closed_at": string | null,"closed_by": string | null,"created_at": string,"created_by": string,"decided_at": string | null,"decided_by": string | null,"description": string | null,"due_on": string,"id": string,"organisation_id": string,"progress": number,"proposed": boolean,"reason": string | null,"status": string,"title": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "closed_at"?: string | null,"closed_by"?: string | null,"created_at"?: string,"created_by": string,"decided_at"?: string | null,"decided_by"?: string | null,"description"?: string | null,"due_on": string,"id"?: string,"organisation_id": string,"progress"?: number,"proposed"?: boolean,"reason"?: string | null,"status": string,"title": string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "closed_at"?: string | null,"closed_by"?: string | null,"created_at"?: string,"created_by"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"description"?: string | null,"due_on"?: string,"id"?: string,"organisation_id"?: string,"progress"?: number,"proposed"?: boolean,"reason"?: string | null,"status"?: string,"title"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "goals_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "goals_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"hand_payment_events": {
                  Row: {
                    "actor_id": string,"bank_value_date": string | null,"created_at": string,"id": string,"kind": string,"organisation_bank_account_id": string | null,"organisation_id": string,"other_payment_id": string | null,"payment_id": string,"reason": string | null,"statement_line_id": string | null,"undoes": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id": string,"bank_value_date"?: string | null,"created_at"?: string,"id"?: string,"kind": string,"organisation_bank_account_id"?: string | null,"organisation_id": string,"other_payment_id"?: string | null,"payment_id": string,"reason"?: string | null,"statement_line_id"?: string | null,"undoes"?: string | null
                  }
                  Update: {
                    "actor_id"?: string,"bank_value_date"?: string | null,"created_at"?: string,"id"?: string,"kind"?: string,"organisation_bank_account_id"?: string | null,"organisation_id"?: string,"other_payment_id"?: string | null,"payment_id"?: string,"reason"?: string | null,"statement_line_id"?: string | null,"undoes"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "hand_payment_events_account_fkey"
      columns: ["organisation_id","organisation_bank_account_id"]
isOneToOne: false
      referencedRelation: "organisation_bank_accounts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "hand_payment_events_line_fkey"
      columns: ["organisation_id","statement_line_id"]
isOneToOne: false
      referencedRelation: "bank_statement_lines"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "hand_payment_events_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "hand_payment_events_other_fkey"
      columns: ["organisation_id","other_payment_id"]
isOneToOne: false
      referencedRelation: "payment_facts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "hand_payment_events_other_fkey"
      columns: ["organisation_id","other_payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "hand_payment_events_payment_fkey"
      columns: ["organisation_id","payment_id"]
isOneToOne: false
      referencedRelation: "payment_facts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "hand_payment_events_payment_fkey"
      columns: ["organisation_id","payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "hand_payment_events_undoes_fkey"
      columns: ["organisation_id","undoes"]
isOneToOne: false
      referencedRelation: "hand_payment_events"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"headcount_plan_entries": {
                  Row: {
                    "created_at": string,"created_by": string | null,"department_id": string | null,"from_month": string,"id": string,"job_title": string | null,"organisation_id": string,"planned": number | null,"seq": number,"site_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"department_id"?: string | null,"from_month": string,"id"?: string,"job_title"?: string | null,"organisation_id": string,"planned"?: number | null,"seq"?: never,"site_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"department_id"?: string | null,"from_month"?: string,"id"?: string,"job_title"?: string | null,"organisation_id"?: string,"planned"?: number | null,"seq"?: never,"site_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "headcount_plan_entries_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"headcount_requirements": {
                  Row: {
                    "band": string,"contract_id": string,"created_at": string,"created_by": string | null,"days_of_week": (number)[],"duration_minutes": number | null,"end_time": string,"id": string,"kind": string | null,"notes": string | null,"organisation_id": string,"post_name": string | null,"required_count": number,"role": string,"site_id": string,"start_time": string,"unit": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "band"?: string,"contract_id": string,"created_at"?: string,"created_by"?: string | null,"days_of_week": (number)[],"duration_minutes"?: never,"end_time": string,"id"?: string,"kind"?: never,"notes"?: string | null,"organisation_id": string,"post_name"?: string | null,"required_count": number,"role": string,"site_id": string,"start_time": string,"unit": string,"updated_at"?: string
                  }
                  Update: {
                    "band"?: string,"contract_id"?: string,"created_at"?: string,"created_by"?: string | null,"days_of_week"?: (number)[],"duration_minutes"?: never,"end_time"?: string,"id"?: string,"kind"?: never,"notes"?: string | null,"organisation_id"?: string,"post_name"?: string | null,"required_count"?: number,"role"?: string,"site_id"?: string,"start_time"?: string,"unit"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "headcount_requirements_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "headcount_requirements_contract_site_fkey"
      columns: ["organisation_id","contract_id","site_id"]
isOneToOne: false
      referencedRelation: "contract_sites"
      referencedColumns: ["organisation_id","contract_id","site_id"]
    },{
      foreignKeyName: "headcount_requirements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"hmo_plans": {
                  Row: {
                    "created_at": string,"id": string,"organisation_id": string,"plan_name": string,"provider_name": string,"retired_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"organisation_id": string,"plan_name": string,"provider_name": string,"retired_at"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"organisation_id"?: string,"plan_name"?: string,"provider_name"?: string,"retired_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "hmo_plans_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"id_card_events": {
                  Row: {
                    "actor_id": string | null,"at": string,"card_id": string,"id": string,"keep_until": string | null,"kind": string,"organisation_id": string,"reason": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"at"?: string,"card_id": string,"id"?: string,"keep_until"?: string | null,"kind": string,"organisation_id": string,"reason"?: string | null,"worker_id": string
                  }
                  Update: {
                    "actor_id"?: string | null,"at"?: string,"card_id"?: string,"id"?: string,"keep_until"?: string | null,"kind"?: string,"organisation_id"?: string,"reason"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "id_card_events_card_fkey"
      columns: ["organisation_id","card_id"]
isOneToOne: false
      referencedRelation: "id_cards"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "id_card_events_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "id_card_events_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"id_card_notices": {
                  Row: {
                    "id": string,"notice_version": string,"organisation_id": string,"read_at": string,"recorded_by": string,"source": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"notice_version": string,"organisation_id": string,"read_at"?: string,"recorded_by": string,"source": string,"worker_id": string
                  }
                  Update: {
                    "id"?: string,"notice_version"?: string,"organisation_id"?: string,"read_at"?: string,"recorded_by"?: string,"source"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "id_card_notices_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "id_card_notices_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"id_card_settings": {
                  Row: {
                    "enabled": boolean,"id": string,"organisation_id": string,"set_at": string,"set_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "enabled": boolean,"id"?: string,"organisation_id": string,"set_at"?: string,"set_by": string
                  }
                  Update: {
                    "enabled"?: boolean,"id"?: string,"organisation_id"?: string,"set_at"?: string,"set_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "id_card_settings_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"id_cards": {
                  Row: {
                    "card_number": number,"code_hash": string,"code_key_version": number,"created_at": string,"department_name": string | null,"full_name": string,"id": string,"issued_on": string,"job_title": string,"notice_id": string,"organisation_id": string,"photo_confirmed_by": string,"photo_ext": string,"photo_path": string,"photo_source": string,"profile_photo_id": string | null,"replaces_card_id": string | null,"self_confirmed": boolean,"staff_id": string,"valid_until": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "card_number": number,"code_hash": string,"code_key_version": number,"created_at"?: string,"department_name"?: string | null,"full_name": string,"id": string,"issued_on": string,"job_title": string,"notice_id": string,"organisation_id": string,"photo_confirmed_by": string,"photo_ext": string,"photo_path": string,"photo_source": string,"profile_photo_id"?: string | null,"replaces_card_id"?: string | null,"self_confirmed"?: boolean,"staff_id": string,"valid_until": string,"worker_id": string
                  }
                  Update: {
                    "card_number"?: number,"code_hash"?: string,"code_key_version"?: number,"created_at"?: string,"department_name"?: string | null,"full_name"?: string,"id"?: string,"issued_on"?: string,"job_title"?: string,"notice_id"?: string,"organisation_id"?: string,"photo_confirmed_by"?: string,"photo_ext"?: string,"photo_path"?: string,"photo_source"?: string,"profile_photo_id"?: string | null,"replaces_card_id"?: string | null,"self_confirmed"?: boolean,"staff_id"?: string,"valid_until"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "id_cards_notice_fkey"
      columns: ["organisation_id","notice_id"]
isOneToOne: false
      referencedRelation: "id_card_notices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "id_cards_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "id_cards_profile_photo_fkey"
      columns: ["organisation_id","profile_photo_id"]
isOneToOne: false
      referencedRelation: "profile_photos"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "id_cards_replaces_fkey"
      columns: ["organisation_id","replaces_card_id"]
isOneToOne: false
      referencedRelation: "id_cards"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "id_cards_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"import_batches": {
                  Row: {
                    "cancelled_at": string | null,"columns": (string)[],"committed_at": string | null,"committed_by": string | null,"created_at": string,"created_by": string | null,"file_format": string,"file_name": string,"file_notes": NonNullable<Json>,"file_path": string,"file_problems": NonNullable<Json>,"file_removed_at": string | null,"id": string,"organisation_id": string,"rows_held": number,"rows_imported": number,"rows_ready": number,"rows_total": number,"status": Database["public"]['Enums']["import_batch_status"],"summary": Json | null,"updated_at": string,"validated_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "cancelled_at"?: string | null,"columns"?: (string)[],"committed_at"?: string | null,"committed_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"file_format": string,"file_name": string,"file_notes"?: NonNullable<Json>,"file_path": string,"file_problems"?: NonNullable<Json>,"file_removed_at"?: string | null,"id"?: string,"organisation_id": string,"rows_held"?: number,"rows_imported"?: number,"rows_ready"?: number,"rows_total"?: number,"status"?: Database["public"]['Enums']["import_batch_status"],"summary"?: Json | null,"updated_at"?: string,"validated_at"?: string | null
                  }
                  Update: {
                    "cancelled_at"?: string | null,"columns"?: (string)[],"committed_at"?: string | null,"committed_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"file_format"?: string,"file_name"?: string,"file_notes"?: NonNullable<Json>,"file_path"?: string,"file_problems"?: NonNullable<Json>,"file_removed_at"?: string | null,"id"?: string,"organisation_id"?: string,"rows_held"?: number,"rows_imported"?: number,"rows_ready"?: number,"rows_total"?: number,"status"?: Database["public"]['Enums']["import_batch_status"],"summary"?: Json | null,"updated_at"?: string,"validated_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "import_batches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"import_rows": {
                  Row: {
                    "attention": boolean,"bank_account_enc": string | null,"batch_id": string,"created_at": string,"errors": NonNullable<Json>,"extra_values": number,"fixes": NonNullable<Json>,"id": string,"imported_at": string | null,"nin_enc": string | null,"normalised": Json | null,"numeric_columns": (string)[],"organisation_id": string,"raw": NonNullable<Json>,"row_number": number,"rsa_pin_enc": string | null,"status": Database["public"]['Enums']["import_row_status"],"updated_at": string,"warnings": NonNullable<Json>,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "attention"?: boolean,"bank_account_enc"?: string | null,"batch_id": string,"created_at"?: string,"errors"?: NonNullable<Json>,"extra_values"?: number,"fixes"?: NonNullable<Json>,"id"?: string,"imported_at"?: string | null,"nin_enc"?: string | null,"normalised"?: Json | null,"numeric_columns"?: (string)[],"organisation_id": string,"raw": NonNullable<Json>,"row_number": number,"rsa_pin_enc"?: string | null,"status": Database["public"]['Enums']["import_row_status"],"updated_at"?: string,"warnings"?: NonNullable<Json>,"worker_id"?: string | null
                  }
                  Update: {
                    "attention"?: boolean,"bank_account_enc"?: string | null,"batch_id"?: string,"created_at"?: string,"errors"?: NonNullable<Json>,"extra_values"?: number,"fixes"?: NonNullable<Json>,"id"?: string,"imported_at"?: string | null,"nin_enc"?: string | null,"normalised"?: Json | null,"numeric_columns"?: (string)[],"organisation_id"?: string,"raw"?: NonNullable<Json>,"row_number"?: number,"rsa_pin_enc"?: string | null,"status"?: Database["public"]['Enums']["import_row_status"],"updated_at"?: string,"warnings"?: NonNullable<Json>,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "import_rows_batch_fkey"
      columns: ["organisation_id","batch_id"]
isOneToOne: false
      referencedRelation: "import_batches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "import_rows_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "import_rows_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"inbox_items": {
                  Row: {
                    "body": string,"created_at": string,"emailed_at": string | null,"id": string,"kind": string,"link_path": string | null,"no_show_assignment_id": string | null,"organisation_id": string,"payslip_id": string | null,"read_at": string | null,"roster_publication_id": string | null,"title": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"created_at"?: string,"emailed_at"?: string | null,"id"?: string,"kind": string,"link_path"?: string | null,"no_show_assignment_id"?: string | null,"organisation_id": string,"payslip_id"?: string | null,"read_at"?: string | null,"roster_publication_id"?: string | null,"title": string,"worker_id": string
                  }
                  Update: {
                    "body"?: string,"created_at"?: string,"emailed_at"?: string | null,"id"?: string,"kind"?: string,"link_path"?: string | null,"no_show_assignment_id"?: string | null,"organisation_id"?: string,"payslip_id"?: string | null,"read_at"?: string | null,"roster_publication_id"?: string | null,"title"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "inbox_items_no_show_assignment_fkey"
      columns: ["organisation_id","no_show_assignment_id"]
isOneToOne: false
      referencedRelation: "shift_assignments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "inbox_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inbox_items_payslip_fkey"
      columns: ["organisation_id","payslip_id"]
isOneToOne: false
      referencedRelation: "payslips"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "inbox_items_roster_publication_fkey"
      columns: ["organisation_id","roster_publication_id"]
isOneToOne: false
      referencedRelation: "roster_publications"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "inbox_items_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"incident_kinds": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"name": string,"organisation_id": string,"sort_order": number,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name": string,"organisation_id": string,"sort_order"?: number,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name"?: string,"organisation_id"?: string,"sort_order"?: number,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "incident_kinds_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"incident_notes": {
                  Row: {
                    "author_id": string,"body": string | null,"created_at": string,"id": string,"incident_id": string,"kind": string,"new_kind_id": string | null,"new_severity": string | null,"organisation_id": string,"reason": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "author_id"?: string,"body"?: string | null,"created_at"?: string,"id"?: string,"incident_id": string,"kind": string,"new_kind_id"?: string | null,"new_severity"?: string | null,"organisation_id": string,"reason"?: string | null
                  }
                  Update: {
                    "author_id"?: string,"body"?: string | null,"created_at"?: string,"id"?: string,"incident_id"?: string,"kind"?: string,"new_kind_id"?: string | null,"new_severity"?: string | null,"organisation_id"?: string,"reason"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "incident_notes_incident_fkey"
      columns: ["organisation_id","incident_id"]
isOneToOne: false
      referencedRelation: "incidents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "incident_notes_new_kind_fkey"
      columns: ["organisation_id","new_kind_id"]
isOneToOne: false
      referencedRelation: "incident_kinds"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "incident_notes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"incident_photos": {
                  Row: {
                    "content_type": string,"created_at": string,"id": string,"incident_id": string,"organisation_id": string,"position": number,"size_bytes": number,"storage_path": string,"uploaded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "content_type": string,"created_at"?: string,"id"?: string,"incident_id": string,"organisation_id": string,"position": number,"size_bytes": number,"storage_path": string,"uploaded_by"?: string
                  }
                  Update: {
                    "content_type"?: string,"created_at"?: string,"id"?: string,"incident_id"?: string,"organisation_id"?: string,"position"?: number,"size_bytes"?: number,"storage_path"?: string,"uploaded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "incident_photos_incident_fkey"
      columns: ["organisation_id","incident_id"]
isOneToOne: false
      referencedRelation: "incidents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "incident_photos_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"incidents": {
                  Row: {
                    "about_membership_id": string | null,"about_supervisor": boolean,"about_user_id": string | null,"about_worker_id": string | null,"client_event_id": string | null,"client_summary": string | null,"client_visible": boolean,"closed_at": string | null,"created_at": string,"current_kind_id": string,"current_severity": string,"description": string,"id": string,"kind_id": string,"occurred_at": string,"organisation_id": string,"payload_hash": string | null,"photo_count": number,"reported_at": string,"reported_by": string,"reporter_worker_id": string | null,"severity": string,"site_id": string,"source": string,"status": string,"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "about_membership_id"?: string | null,"about_supervisor"?: boolean,"about_user_id"?: string | null,"about_worker_id"?: string | null,"client_event_id"?: string | null,"client_summary"?: string | null,"client_visible"?: boolean,"closed_at"?: string | null,"created_at"?: string,"current_kind_id": string,"current_severity": string,"description": string,"id"?: string,"kind_id": string,"occurred_at": string,"organisation_id": string,"payload_hash"?: string | null,"photo_count"?: number,"reported_at"?: string,"reported_by": string,"reporter_worker_id"?: string | null,"severity": string,"site_id": string,"source": string,"status"?: string,"title": string,"updated_at"?: string
                  }
                  Update: {
                    "about_membership_id"?: string | null,"about_supervisor"?: boolean,"about_user_id"?: string | null,"about_worker_id"?: string | null,"client_event_id"?: string | null,"client_summary"?: string | null,"client_visible"?: boolean,"closed_at"?: string | null,"created_at"?: string,"current_kind_id"?: string,"current_severity"?: string,"description"?: string,"id"?: string,"kind_id"?: string,"occurred_at"?: string,"organisation_id"?: string,"payload_hash"?: string | null,"photo_count"?: number,"reported_at"?: string,"reported_by"?: string,"reporter_worker_id"?: string | null,"severity"?: string,"site_id"?: string,"source"?: string,"status"?: string,"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "incidents_about_worker_fkey"
      columns: ["organisation_id","about_worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "incidents_current_kind_fkey"
      columns: ["organisation_id","current_kind_id"]
isOneToOne: false
      referencedRelation: "incident_kinds"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "incidents_kind_fkey"
      columns: ["organisation_id","kind_id"]
isOneToOne: false
      referencedRelation: "incident_kinds"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "incidents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "incidents_reporter_fkey"
      columns: ["organisation_id","reporter_worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "incidents_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"invoice_documents": {
                  Row: {
                    "id": string,"invoice_id": string,"made_at": string,"made_by": string | null,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"invoice_id": string,"made_at"?: string,"made_by"?: string | null,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  Update: {
                    "id"?: string,"invoice_id"?: string,"made_at"?: string,"made_by"?: string | null,"organisation_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "invoice_documents_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_documents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"invoice_line_sources": {
                  Row: {
                    "contract_id": string,"cost_entry_id": string | null,"cost_kobo": number | null,"cost_month": string | null,"created_at": string,"id": string,"invoice_id": string,"kind": string,"line_id": string,"markup_bps": number | null,"minutes": number,"organisation_id": string,"ot_minutes": number,"part": string | null,"period_from": string | null,"period_to": string | null,"phase_review_id": string | null,"stands": boolean,"stock_movement_id": string | null,"work_unit_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "contract_id": string,"cost_entry_id"?: string | null,"cost_kobo"?: number | null,"cost_month"?: string | null,"created_at"?: string,"id"?: string,"invoice_id": string,"kind": string,"line_id": string,"markup_bps"?: number | null,"minutes"?: number,"organisation_id": string,"ot_minutes"?: number,"part"?: string | null,"period_from"?: string | null,"period_to"?: string | null,"phase_review_id"?: string | null,"stands"?: boolean,"stock_movement_id"?: string | null,"work_unit_id"?: string | null
                  }
                  Update: {
                    "contract_id"?: string,"cost_entry_id"?: string | null,"cost_kobo"?: number | null,"cost_month"?: string | null,"created_at"?: string,"id"?: string,"invoice_id"?: string,"kind"?: string,"line_id"?: string,"markup_bps"?: number | null,"minutes"?: number,"organisation_id"?: string,"ot_minutes"?: number,"part"?: string | null,"period_from"?: string | null,"period_to"?: string | null,"phase_review_id"?: string | null,"stands"?: boolean,"stock_movement_id"?: string | null,"work_unit_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "invoice_line_sources_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_line_sources_cost_entry_fkey"
      columns: ["organisation_id","cost_entry_id"]
isOneToOne: false
      referencedRelation: "cost_entries"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_line_sources_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_line_sources_line_fkey"
      columns: ["organisation_id","invoice_id","line_id"]
isOneToOne: false
      referencedRelation: "invoice_lines"
      referencedColumns: ["organisation_id","invoice_id","id"]
    },{
      foreignKeyName: "invoice_line_sources_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "invoice_line_sources_phase_review_fkey"
      columns: ["organisation_id","phase_review_id"]
isOneToOne: false
      referencedRelation: "project_phase_reviews"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_line_sources_stock_movement_fkey"
      columns: ["organisation_id","stock_movement_id"]
isOneToOne: false
      referencedRelation: "stock_movements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_line_sources_work_unit_fkey"
      columns: ["organisation_id","work_unit_id"]
isOneToOne: false
      referencedRelation: "work_units"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"invoice_lines": {
                  Row: {
                    "amount_kobo": number,"created_at": string,"currency": string,"deduction_vat_kobo": number | null,"deposit_invoice_id": string | null,"description": string,"disbursement": boolean,"expected_wht_kobo": number,"id": string,"invoice_id": string,"kind": string,"manual_quantity": number | null,"manual_reason": string | null,"organisation_id": string,"position": number,"quantity": string,"rate_card_id": string | null,"rate_line_id": string | null,"service_type": string,"site_id": string | null,"source_summary": string,"unit": string,"unit_rate_kobo": number,"vatable": boolean,"wht_rate_bps": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"created_at"?: string,"currency"?: string,"deduction_vat_kobo"?: number | null,"deposit_invoice_id"?: string | null,"description": string,"disbursement"?: boolean,"expected_wht_kobo": number,"id"?: string,"invoice_id": string,"kind": string,"manual_quantity"?: number | null,"manual_reason"?: string | null,"organisation_id": string,"position": number,"quantity": string,"rate_card_id"?: string | null,"rate_line_id"?: string | null,"service_type": string,"site_id"?: string | null,"source_summary": string,"unit": string,"unit_rate_kobo": number,"vatable": boolean,"wht_rate_bps": number
                  }
                  Update: {
                    "amount_kobo"?: number,"created_at"?: string,"currency"?: string,"deduction_vat_kobo"?: number | null,"deposit_invoice_id"?: string | null,"description"?: string,"disbursement"?: boolean,"expected_wht_kobo"?: number,"id"?: string,"invoice_id"?: string,"kind"?: string,"manual_quantity"?: number | null,"manual_reason"?: string | null,"organisation_id"?: string,"position"?: number,"quantity"?: string,"rate_card_id"?: string | null,"rate_line_id"?: string | null,"service_type"?: string,"site_id"?: string | null,"source_summary"?: string,"unit"?: string,"unit_rate_kobo"?: number,"vatable"?: boolean,"wht_rate_bps"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "invoice_lines_deposit_invoice_fkey"
      columns: ["organisation_id","deposit_invoice_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_lines_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_lines_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "invoice_lines_rate_card_fkey"
      columns: ["organisation_id","rate_card_id"]
isOneToOne: false
      referencedRelation: "rate_cards"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_lines_rate_line_fkey"
      columns: ["organisation_id","rate_line_id"]
isOneToOne: false
      referencedRelation: "rate_card_lines"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_lines_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"invoice_sends": {
                  Row: {
                    "cc_invoice_email": boolean,"client_id": string,"contact_ids": (string)[],"created_at": string,"error_name": string | null,"finished_at": string | null,"id": string,"invoice_id": string,"kind": string,"organisation_id": string,"receipt_id": string | null,"recipients": number,"refused_by": string | null,"resend_message_id": string | null,"sent_by": string | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cc_invoice_email": boolean,"client_id": string,"contact_ids": (string)[],"created_at"?: string,"error_name"?: string | null,"finished_at"?: string | null,"id"?: string,"invoice_id": string,"kind": string,"organisation_id": string,"receipt_id"?: string | null,"recipients": number,"refused_by"?: string | null,"resend_message_id"?: string | null,"sent_by"?: string | null,"status": string
                  }
                  Update: {
                    "cc_invoice_email"?: boolean,"client_id"?: string,"contact_ids"?: (string)[],"created_at"?: string,"error_name"?: string | null,"finished_at"?: string | null,"id"?: string,"invoice_id"?: string,"kind"?: string,"organisation_id"?: string,"receipt_id"?: string | null,"recipients"?: number,"refused_by"?: string | null,"resend_message_id"?: string | null,"sent_by"?: string | null,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "invoice_sends_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_sends_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoice_sends_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "invoice_sends_receipt_fkey"
      columns: ["organisation_id","receipt_id"]
isOneToOne: false
      referencedRelation: "receipts"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"invoices": {
                  Row: {
                    "bank_name_checked": boolean | null,"bank_trust": string | null,"bank_trust_business_type": string | null,"bank_verification_id": string | null,"bank_verified_at": string | null,"billed_early_reason": string | null,"client_address": string | null,"client_deducts_wht": string,"client_id": string,"client_legal_name": string | null,"client_tin": string | null,"client_withholds_vat": boolean,"contract_id": string,"contract_name": string | null,"contract_reference": string | null,"created_at": string,"created_by": string,"currency": string,"deposit_base_kobo": number | null,"deposit_paid_on": string | null,"deposit_percent_bps": number | null,"deposit_service": string | null,"deposit_statement_line_id": string | null,"discard_reason": string | null,"discarded_at": string | null,"discarded_by": string | null,"due_date": string | null,"expected_vat_withheld_kobo": number,"expected_wht_kobo": number,"id": string,"inputs_sha256": string,"issue_date": string | null,"kind": string,"lifecycle": string,"number": string | null,"number_value": number | null,"organisation_bank_account_id": string | null,"organisation_id": string,"period_from": string,"period_to": string,"posted_at": string | null,"posted_by": string | null,"priced_on": string,"refreshed_at": string | null,"refreshed_by": string | null,"small_business_footer": string | null,"subtotal_kobo": number,"supplier_address": string | null,"supplier_legal_name": string | null,"supplier_rc_number": string | null,"supplier_tin": string | null,"supplier_trading_name": string | null,"terms_days": number | null,"total_kobo": number,"vat_kobo": number,"vat_off_basis": string | null,"vat_off_note": string | null,"vat_rate_bps": number,"vat_rate_id": string | null,"vat_reference": string | null,"vat_treatment": string,"vatable_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "bank_name_checked"?: boolean | null,"bank_trust"?: string | null,"bank_trust_business_type"?: string | null,"bank_verification_id"?: string | null,"bank_verified_at"?: string | null,"billed_early_reason"?: string | null,"client_address"?: string | null,"client_deducts_wht": string,"client_id": string,"client_legal_name"?: string | null,"client_tin"?: string | null,"client_withholds_vat": boolean,"contract_id": string,"contract_name"?: string | null,"contract_reference"?: string | null,"created_at"?: string,"created_by": string,"currency"?: string,"deposit_base_kobo"?: number | null,"deposit_paid_on"?: string | null,"deposit_percent_bps"?: number | null,"deposit_service"?: string | null,"deposit_statement_line_id"?: string | null,"discard_reason"?: string | null,"discarded_at"?: string | null,"discarded_by"?: string | null,"due_date"?: string | null,"expected_vat_withheld_kobo": number,"expected_wht_kobo": number,"id"?: string,"inputs_sha256": string,"issue_date"?: string | null,"kind"?: string,"lifecycle"?: string,"number"?: string | null,"number_value"?: number | null,"organisation_bank_account_id"?: string | null,"organisation_id": string,"period_from": string,"period_to": string,"posted_at"?: string | null,"posted_by"?: string | null,"priced_on": string,"refreshed_at"?: string | null,"refreshed_by"?: string | null,"small_business_footer"?: string | null,"subtotal_kobo": number,"supplier_address"?: string | null,"supplier_legal_name"?: string | null,"supplier_rc_number"?: string | null,"supplier_tin"?: string | null,"supplier_trading_name"?: string | null,"terms_days"?: number | null,"total_kobo": number,"vat_kobo": number,"vat_off_basis"?: string | null,"vat_off_note"?: string | null,"vat_rate_bps": number,"vat_rate_id"?: string | null,"vat_reference"?: string | null,"vat_treatment": string,"vatable_kobo": number
                  }
                  Update: {
                    "bank_name_checked"?: boolean | null,"bank_trust"?: string | null,"bank_trust_business_type"?: string | null,"bank_verification_id"?: string | null,"bank_verified_at"?: string | null,"billed_early_reason"?: string | null,"client_address"?: string | null,"client_deducts_wht"?: string,"client_id"?: string,"client_legal_name"?: string | null,"client_tin"?: string | null,"client_withholds_vat"?: boolean,"contract_id"?: string,"contract_name"?: string | null,"contract_reference"?: string | null,"created_at"?: string,"created_by"?: string,"currency"?: string,"deposit_base_kobo"?: number | null,"deposit_paid_on"?: string | null,"deposit_percent_bps"?: number | null,"deposit_service"?: string | null,"deposit_statement_line_id"?: string | null,"discard_reason"?: string | null,"discarded_at"?: string | null,"discarded_by"?: string | null,"due_date"?: string | null,"expected_vat_withheld_kobo"?: number,"expected_wht_kobo"?: number,"id"?: string,"inputs_sha256"?: string,"issue_date"?: string | null,"kind"?: string,"lifecycle"?: string,"number"?: string | null,"number_value"?: number | null,"organisation_bank_account_id"?: string | null,"organisation_id"?: string,"period_from"?: string,"period_to"?: string,"posted_at"?: string | null,"posted_by"?: string | null,"priced_on"?: string,"refreshed_at"?: string | null,"refreshed_by"?: string | null,"small_business_footer"?: string | null,"subtotal_kobo"?: number,"supplier_address"?: string | null,"supplier_legal_name"?: string | null,"supplier_rc_number"?: string | null,"supplier_tin"?: string | null,"supplier_trading_name"?: string | null,"terms_days"?: number | null,"total_kobo"?: number,"vat_kobo"?: number,"vat_off_basis"?: string | null,"vat_off_note"?: string | null,"vat_rate_bps"?: number,"vat_rate_id"?: string | null,"vat_reference"?: string | null,"vat_treatment"?: string,"vatable_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "invoices_bank_account_fkey"
      columns: ["organisation_id","organisation_bank_account_id"]
isOneToOne: false
      referencedRelation: "organisation_bank_accounts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoices_bank_verification_fkey"
      columns: ["organisation_id","bank_verification_id"]
isOneToOne: false
      referencedRelation: "bank_verifications"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoices_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoices_contract_fkey"
      columns: ["organisation_id","contract_id","client_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "invoices_deposit_statement_line_fkey"
      columns: ["organisation_id","deposit_statement_line_id"]
isOneToOne: false
      referencedRelation: "bank_statement_lines"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "invoices_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"items": {
                  Row: {
                    "category_id": string | null,"created_at": string,"created_by": string | null,"id": string,"is_equipment": boolean,"name": string,"organisation_id": string,"reorder_level_milli": number,"sector": string | null,"status": string,"unit": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "category_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"is_equipment"?: boolean,"name": string,"organisation_id": string,"reorder_level_milli"?: number,"sector"?: string | null,"status"?: string,"unit": string,"updated_at"?: string
                  }
                  Update: {
                    "category_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"id"?: string,"is_equipment"?: boolean,"name"?: string,"organisation_id"?: string,"reorder_level_milli"?: number,"sector"?: string | null,"status"?: string,"unit"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "items_category_fkey"
      columns: ["organisation_id","category_id"]
isOneToOne: false
      referencedRelation: "cost_categories"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"job_applicant_notes": {
                  Row: {
                    "applicant_id": string,"body": string,"created_at": string,"created_by": string,"id": string,"organisation_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "applicant_id": string,"body": string,"created_at"?: string,"created_by": string,"id"?: string,"organisation_id": string
                  }
                  Update: {
                    "applicant_id"?: string,"body"?: string,"created_at"?: string,"created_by"?: string,"id"?: string,"organisation_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "job_applicant_notes_applicant_fkey"
      columns: ["organisation_id","applicant_id"]
isOneToOne: false
      referencedRelation: "job_applicants"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "job_applicant_notes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"job_applicants": {
                  Row: {
                    "created_at": string,"created_by": string | null,"cv_added_at": string | null,"cv_file_name": string | null,"cv_path": string | null,"cv_sha256": string | null,"cv_size_bytes": number | null,"decided_at": string | null,"email": string | null,"first_name": string,"held_at": string | null,"held_by": string | null,"hold_reason": string | null,"id": string,"last_name": string,"notice_version": string | null,"opening_id": string,"organisation_id": string,"phone": string | null,"source": string,"stage": string,"stage_changed_at": string,"summary": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"cv_added_at"?: string | null,"cv_file_name"?: string | null,"cv_path"?: string | null,"cv_sha256"?: string | null,"cv_size_bytes"?: number | null,"decided_at"?: string | null,"email"?: string | null,"first_name": string,"held_at"?: string | null,"held_by"?: string | null,"hold_reason"?: string | null,"id"?: string,"last_name": string,"notice_version"?: string | null,"opening_id": string,"organisation_id": string,"phone"?: string | null,"source"?: string,"stage"?: string,"stage_changed_at"?: string,"summary"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"cv_added_at"?: string | null,"cv_file_name"?: string | null,"cv_path"?: string | null,"cv_sha256"?: string | null,"cv_size_bytes"?: number | null,"decided_at"?: string | null,"email"?: string | null,"first_name"?: string,"held_at"?: string | null,"held_by"?: string | null,"hold_reason"?: string | null,"id"?: string,"last_name"?: string,"notice_version"?: string | null,"opening_id"?: string,"organisation_id"?: string,"phone"?: string | null,"source"?: string,"stage"?: string,"stage_changed_at"?: string,"summary"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "job_applicants_opening_fkey"
      columns: ["organisation_id","opening_id"]
isOneToOne: false
      referencedRelation: "job_openings"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "job_applicants_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"job_offer_answers": {
                  Row: {
                    "answer": string,"at": string,"body_sha256": string,"email": string,"id": string,"link_id": string,"link_sent_at": string,"offer_id": string,"organisation_id": string,"pdf_sha256": string | null,"reason": string | null,"statement": string,"typed_name": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "answer": string,"at"?: string,"body_sha256": string,"email": string,"id"?: string,"link_id": string,"link_sent_at": string,"offer_id": string,"organisation_id": string,"pdf_sha256"?: string | null,"reason"?: string | null,"statement": string,"typed_name"?: string | null
                  }
                  Update: {
                    "answer"?: string,"at"?: string,"body_sha256"?: string,"email"?: string,"id"?: string,"link_id"?: string,"link_sent_at"?: string,"offer_id"?: string,"organisation_id"?: string,"pdf_sha256"?: string | null,"reason"?: string | null,"statement"?: string,"typed_name"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "job_offer_answers_link_fkey"
      columns: ["organisation_id","link_id"]
isOneToOne: false
      referencedRelation: "letter_links"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "job_offer_answers_offer_fkey"
      columns: ["organisation_id","offer_id"]
isOneToOne: false
      referencedRelation: "job_offers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "job_offer_answers_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"job_offer_contents": {
                  Row: {
                    "body": string,"body_sha256": string,"company_address": string | null,"company_name": string,"logo_path": string | null,"offer_id": string,"organisation_id": string,"person_name": string,"sent_pdf_at": string | null,"sent_pdf_bytes": number | null,"sent_pdf_object": string | null,"sent_pdf_sha256": string | null,"signed_pdf_at": string | null,"signed_pdf_bytes": number | null,"signed_pdf_object": string | null,"signed_pdf_sha256": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"body_sha256": string,"company_address"?: string | null,"company_name": string,"logo_path"?: string | null,"offer_id": string,"organisation_id": string,"person_name": string,"sent_pdf_at"?: string | null,"sent_pdf_bytes"?: number | null,"sent_pdf_object"?: string | null,"sent_pdf_sha256"?: string | null,"signed_pdf_at"?: string | null,"signed_pdf_bytes"?: number | null,"signed_pdf_object"?: string | null,"signed_pdf_sha256"?: string | null
                  }
                  Update: {
                    "body"?: string,"body_sha256"?: string,"company_address"?: string | null,"company_name"?: string,"logo_path"?: string | null,"offer_id"?: string,"organisation_id"?: string,"person_name"?: string,"sent_pdf_at"?: string | null,"sent_pdf_bytes"?: number | null,"sent_pdf_object"?: string | null,"sent_pdf_sha256"?: string | null,"signed_pdf_at"?: string | null,"signed_pdf_bytes"?: number | null,"signed_pdf_object"?: string | null,"signed_pdf_sha256"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "job_offer_contents_offer_fkey"
      columns: ["organisation_id","offer_id"]
isOneToOne: false
      referencedRelation: "job_offers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "job_offer_contents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"job_offers": {
                  Row: {
                    "answered_at": string | null,"closed_at": string | null,"closed_by": string | null,"closed_note": string | null,"contains_pay": boolean,"document_id": string | null,"email": string,"first_name": string,"id": string,"is_contract": boolean,"job_title": string | null,"last_name": string,"misdirected_at": string | null,"misdirected_by": string | null,"misdirected_note": string | null,"name": string,"organisation_id": string,"reason": string | null,"sent_at": string,"sent_by": string,"signer_email": string,"signer_name": string,"signer_role": string,"start_date": string | null,"status": string,"template_id": string,"template_version_id": string,"withdrawn_by": string | null,"withdrawn_kind": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "answered_at"?: string | null,"closed_at"?: string | null,"closed_by"?: string | null,"closed_note"?: string | null,"contains_pay": boolean,"document_id"?: string | null,"email": string,"first_name": string,"id"?: string,"is_contract": boolean,"job_title"?: string | null,"last_name": string,"misdirected_at"?: string | null,"misdirected_by"?: string | null,"misdirected_note"?: string | null,"name": string,"organisation_id": string,"reason"?: string | null,"sent_at"?: string,"sent_by": string,"signer_email": string,"signer_name": string,"signer_role": string,"start_date"?: string | null,"status"?: string,"template_id": string,"template_version_id": string,"withdrawn_by"?: string | null,"withdrawn_kind"?: string | null
                  }
                  Update: {
                    "answered_at"?: string | null,"closed_at"?: string | null,"closed_by"?: string | null,"closed_note"?: string | null,"contains_pay"?: boolean,"document_id"?: string | null,"email"?: string,"first_name"?: string,"id"?: string,"is_contract"?: boolean,"job_title"?: string | null,"last_name"?: string,"misdirected_at"?: string | null,"misdirected_by"?: string | null,"misdirected_note"?: string | null,"name"?: string,"organisation_id"?: string,"reason"?: string | null,"sent_at"?: string,"sent_by"?: string,"signer_email"?: string,"signer_name"?: string,"signer_role"?: string,"start_date"?: string | null,"status"?: string,"template_id"?: string,"template_version_id"?: string,"withdrawn_by"?: string | null,"withdrawn_kind"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "job_offers_document_fkey"
      columns: ["organisation_id","document_id"]
isOneToOne: false
      referencedRelation: "worker_documents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "job_offers_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "job_offers_template_fkey"
      columns: ["organisation_id","template_id"]
isOneToOne: false
      referencedRelation: "letter_templates"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "job_offers_version_fkey"
      columns: ["organisation_id","template_version_id"]
isOneToOne: false
      referencedRelation: "letter_template_versions"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"job_openings": {
                  Row: {
                    "closed_at": string | null,"created_at": string,"created_by": string,"department_id": string | null,"description": string | null,"id": string,"organisation_id": string,"positions": number,"privacy_email": string | null,"privacy_url": string | null,"public_code": string | null,"site_id": string | null,"status": string,"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "closed_at"?: string | null,"created_at"?: string,"created_by": string,"department_id"?: string | null,"description"?: string | null,"id"?: string,"organisation_id": string,"positions"?: number,"privacy_email"?: string | null,"privacy_url"?: string | null,"public_code"?: string | null,"site_id"?: string | null,"status"?: string,"title": string,"updated_at"?: string
                  }
                  Update: {
                    "closed_at"?: string | null,"created_at"?: string,"created_by"?: string,"department_id"?: string | null,"description"?: string | null,"id"?: string,"organisation_id"?: string,"positions"?: number,"privacy_email"?: string | null,"privacy_url"?: string | null,"public_code"?: string | null,"site_id"?: string | null,"status"?: string,"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "job_openings_department_fkey"
      columns: ["organisation_id","department_id"]
isOneToOne: false
      referencedRelation: "departments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "job_openings_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "job_openings_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"leave_day_answers": {
                  Row: {
                    "created_at": string,"created_by": string,"days": (string)[],"id": string,"leave_request_id": string,"organisation_id": string,"reason": string,"version": number,"worker_id": string,"working": (string)[] | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"days": (string)[],"id"?: string,"leave_request_id": string,"organisation_id": string,"reason": string,"version": number,"worker_id": string,"working"?: (string)[] | null
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"days"?: (string)[],"id"?: string,"leave_request_id"?: string,"organisation_id"?: string,"reason"?: string,"version"?: number,"worker_id"?: string,"working"?: (string)[] | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "leave_day_answers_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "leave_day_answers_request_fkey"
      columns: ["organisation_id","leave_request_id"]
isOneToOne: false
      referencedRelation: "leave_requests"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "leave_day_answers_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"leave_decisions": {
                  Row: {
                    "actor": string,"certificate_seen": boolean,"created_at": string,"days": number,"decision": string,"id": string,"note": string | null,"organisation_id": string,"request_id": string,"step": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor": string,"certificate_seen"?: boolean,"created_at"?: string,"days": number,"decision": string,"id"?: string,"note"?: string | null,"organisation_id": string,"request_id": string,"step": string,"worker_id": string
                  }
                  Update: {
                    "actor"?: string,"certificate_seen"?: boolean,"created_at"?: string,"days"?: number,"decision"?: string,"id"?: string,"note"?: string | null,"organisation_id"?: string,"request_id"?: string,"step"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "leave_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "leave_decisions_request_fkey"
      columns: ["organisation_id","request_id"]
isOneToOne: false
      referencedRelation: "leave_requests"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "leave_decisions_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"leave_entitlements": {
                  Row: {
                    "carry_over_cap_days": number | null,"created_at": string,"created_by": string | null,"days_per_year": number,"effective_from": string,"effective_to": string | null,"id": string,"leave_type_id": string,"organisation_id": string,"pay_min_service_months": number | null,"pay_percent": number
                  }
                  ComputedFields: never
                  Insert: {
                    "carry_over_cap_days"?: number | null,"created_at"?: string,"created_by"?: string | null,"days_per_year": number,"effective_from": string,"effective_to"?: string | null,"id"?: string,"leave_type_id": string,"organisation_id": string,"pay_min_service_months"?: number | null,"pay_percent"?: number
                  }
                  Update: {
                    "carry_over_cap_days"?: number | null,"created_at"?: string,"created_by"?: string | null,"days_per_year"?: number,"effective_from"?: string,"effective_to"?: string | null,"id"?: string,"leave_type_id"?: string,"organisation_id"?: string,"pay_min_service_months"?: number | null,"pay_percent"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "leave_entitlements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "leave_entitlements_type_fkey"
      columns: ["organisation_id","leave_type_id"]
isOneToOne: false
      referencedRelation: "leave_types"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"leave_ledger": {
                  Row: {
                    "accrual_month": number | null,"accrues": boolean,"actor": string | null,"created_at": string,"days": number,"entitlement_id": string | null,"id": string,"kind": string,"leave_type_id": string,"leave_year": number,"organisation_id": string,"reason": string | null,"request_id": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accrual_month"?: number | null,"accrues"?: boolean,"actor"?: string | null,"created_at"?: string,"days": number,"entitlement_id"?: string | null,"id"?: string,"kind": string,"leave_type_id": string,"leave_year": number,"organisation_id": string,"reason"?: string | null,"request_id"?: string | null,"worker_id": string
                  }
                  Update: {
                    "accrual_month"?: number | null,"accrues"?: boolean,"actor"?: string | null,"created_at"?: string,"days"?: number,"entitlement_id"?: string | null,"id"?: string,"kind"?: string,"leave_type_id"?: string,"leave_year"?: number,"organisation_id"?: string,"reason"?: string | null,"request_id"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "leave_ledger_entitlement_fkey"
      columns: ["organisation_id","entitlement_id"]
isOneToOne: false
      referencedRelation: "leave_entitlements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "leave_ledger_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "leave_ledger_request_fkey"
      columns: ["organisation_id","request_id"]
isOneToOne: false
      referencedRelation: "leave_requests"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "leave_ledger_type_fkey"
      columns: ["organisation_id","leave_type_id"]
isOneToOne: false
      referencedRelation: "leave_types"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "leave_ledger_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"leave_request_pay": {
                  Row: {
                    "created_at": string,"organisation_id": string,"pay_below_service": boolean,"pay_percent": number,"request_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"organisation_id": string,"pay_below_service": boolean,"pay_percent": number,"request_id": string
                  }
                  Update: {
                    "created_at"?: string,"organisation_id"?: string,"pay_below_service"?: boolean,"pay_percent"?: number,"request_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "leave_request_pay_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "leave_request_pay_request_fkey"
      columns: ["organisation_id","request_id"]
isOneToOne: false
      referencedRelation: "leave_requests"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"leave_requests": {
                  Row: {
                    "cancel_reason": string | null,"cancelled_at": string | null,"cancelled_by": string | null,"certificate_seen": boolean,"created_at": string,"created_by": string | null,"days": number,"decided_at": string | null,"end_date": string,"extra_needed": boolean,"extra_step_id": string | null,"half": string | null,"id": string,"leave_type_id": string,"leave_year": number,"organisation_id": string,"reason": string | null,"start_date": string,"status": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cancel_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"certificate_seen"?: boolean,"created_at"?: string,"created_by"?: string | null,"days": number,"decided_at"?: string | null,"end_date": string,"extra_needed"?: boolean,"extra_step_id"?: string | null,"half"?: string | null,"id"?: string,"leave_type_id": string,"leave_year": number,"organisation_id": string,"reason"?: string | null,"start_date": string,"status"?: string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "cancel_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"certificate_seen"?: boolean,"created_at"?: string,"created_by"?: string | null,"days"?: number,"decided_at"?: string | null,"end_date"?: string,"extra_needed"?: boolean,"extra_step_id"?: string | null,"half"?: string | null,"id"?: string,"leave_type_id"?: string,"leave_year"?: number,"organisation_id"?: string,"reason"?: string | null,"start_date"?: string,"status"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "leave_requests_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "leave_requests_type_fkey"
      columns: ["organisation_id","leave_type_id"]
isOneToOne: false
      referencedRelation: "leave_types"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "leave_requests_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"leave_types": {
                  Row: {
                    "code": string,"counting": string,"created_at": string,"created_by": string | null,"id": string,"min_service_months": number,"name": string,"needs_certificate": boolean,"organisation_id": string,"paid": boolean,"preset": string | null,"source_label": string | null,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "code": string,"counting"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"min_service_months"?: number,"name": string,"needs_certificate"?: boolean,"organisation_id": string,"paid"?: boolean,"preset"?: string | null,"source_label"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "code"?: string,"counting"?: string,"created_at"?: string,"created_by"?: string | null,"id"?: string,"min_service_months"?: number,"name"?: string,"needs_certificate"?: boolean,"organisation_id"?: string,"paid"?: boolean,"preset"?: string | null,"source_label"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "leave_types_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"letter_contents": {
                  Row: {
                    "body": string,"body_sha256": string,"company_address": string | null,"company_name": string,"letter_id": string,"logo_path": string | null,"organisation_id": string,"person_name": string,"sent_pdf_at": string | null,"sent_pdf_bytes": number | null,"sent_pdf_object": string | null,"sent_pdf_sha256": string | null,"signed_pdf_at": string | null,"signed_pdf_bytes": number | null,"signed_pdf_object": string | null,"signed_pdf_sha256": string | null,"staff_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"body_sha256": string,"company_address"?: string | null,"company_name": string,"letter_id": string,"logo_path"?: string | null,"organisation_id": string,"person_name": string,"sent_pdf_at"?: string | null,"sent_pdf_bytes"?: number | null,"sent_pdf_object"?: string | null,"sent_pdf_sha256"?: string | null,"signed_pdf_at"?: string | null,"signed_pdf_bytes"?: number | null,"signed_pdf_object"?: string | null,"signed_pdf_sha256"?: string | null,"staff_id": string,"worker_id": string
                  }
                  Update: {
                    "body"?: string,"body_sha256"?: string,"company_address"?: string | null,"company_name"?: string,"letter_id"?: string,"logo_path"?: string | null,"organisation_id"?: string,"person_name"?: string,"sent_pdf_at"?: string | null,"sent_pdf_bytes"?: number | null,"sent_pdf_object"?: string | null,"sent_pdf_sha256"?: string | null,"signed_pdf_at"?: string | null,"signed_pdf_bytes"?: number | null,"signed_pdf_object"?: string | null,"signed_pdf_sha256"?: string | null,"staff_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "letter_contents_letter_fkey"
      columns: ["organisation_id","letter_id"]
isOneToOne: false
      referencedRelation: "letters"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letter_contents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "letter_contents_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"letter_links": {
                  Row: {
                    "created_at": string,"created_by": string,"delivery": string | null,"ended_at": string | null,"expires_at": string,"failed_checks": number,"id": string,"offer_id": string,"opened_at": string | null,"organisation_id": string,"token_hash": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"delivery"?: string | null,"ended_at"?: string | null,"expires_at"?: string,"failed_checks"?: number,"id"?: string,"offer_id": string,"opened_at"?: string | null,"organisation_id": string,"token_hash"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"delivery"?: string | null,"ended_at"?: string | null,"expires_at"?: string,"failed_checks"?: number,"id"?: string,"offer_id"?: string,"opened_at"?: string | null,"organisation_id"?: string,"token_hash"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "letter_links_offer_fkey"
      columns: ["organisation_id","offer_id"]
isOneToOne: false
      referencedRelation: "job_offers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letter_links_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"letter_signatures": {
                  Row: {
                    "answer": string,"at": string,"body_sha256": string,"checked_with": string | null,"id": string,"invite_by_sender": boolean | null,"invite_sent_at": string | null,"invite_sent_by": string | null,"letter_id": string,"organisation_id": string,"pdf_sha256": string | null,"pin_set_at": string | null,"reason": string | null,"session_id": string,"signed_in_with": string | null,"statement": string,"typed_name": string | null,"user_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "answer": string,"at"?: string,"body_sha256": string,"checked_with"?: string | null,"id"?: string,"invite_by_sender"?: boolean | null,"invite_sent_at"?: string | null,"invite_sent_by"?: string | null,"letter_id": string,"organisation_id": string,"pdf_sha256"?: string | null,"pin_set_at"?: string | null,"reason"?: string | null,"session_id": string,"signed_in_with"?: string | null,"statement": string,"typed_name"?: string | null,"user_id": string,"worker_id": string
                  }
                  Update: {
                    "answer"?: string,"at"?: string,"body_sha256"?: string,"checked_with"?: string | null,"id"?: string,"invite_by_sender"?: boolean | null,"invite_sent_at"?: string | null,"invite_sent_by"?: string | null,"letter_id"?: string,"organisation_id"?: string,"pdf_sha256"?: string | null,"pin_set_at"?: string | null,"reason"?: string | null,"session_id"?: string,"signed_in_with"?: string | null,"statement"?: string,"typed_name"?: string | null,"user_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "letter_signatures_letter_fkey"
      columns: ["organisation_id","letter_id"]
isOneToOne: false
      referencedRelation: "letters"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letter_signatures_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "letter_signatures_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"letter_template_versions": {
                  Row: {
                    "blanks": (string)[],"body": string,"contains_pay": boolean,"created_at": string,"created_by": string,"id": string,"organisation_id": string,"private": boolean,"template_id": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "blanks": (string)[],"body": string,"contains_pay": boolean,"created_at"?: string,"created_by": string,"id"?: string,"organisation_id": string,"private"?: boolean,"template_id": string,"version": number
                  }
                  Update: {
                    "blanks"?: (string)[],"body"?: string,"contains_pay"?: boolean,"created_at"?: string,"created_by"?: string,"id"?: string,"organisation_id"?: string,"private"?: boolean,"template_id"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "letter_template_versions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "letter_template_versions_template_fkey"
      columns: ["organisation_id","template_id"]
isOneToOne: false
      referencedRelation: "letter_templates"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"letter_templates": {
                  Row: {
                    "created_at": string,"created_by": string,"id": string,"is_contract": boolean,"kind": string,"name": string,"organisation_id": string,"private": boolean,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"id"?: string,"is_contract"?: boolean,"kind": string,"name": string,"organisation_id": string,"private"?: boolean,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"id"?: string,"is_contract"?: boolean,"kind"?: string,"name"?: string,"organisation_id"?: string,"private"?: boolean,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "letter_templates_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"letters": {
                  Row: {
                    "answered_at": string | null,"contains_pay": boolean,"document_id": string | null,"due_on": string | null,"due_reminded_at": string | null,"ended_by": string | null,"id": string,"inbox_item_id": string,"is_contract": boolean,"kind": string,"name": string,"offer_id": string | null,"organisation_id": string,"policy_send_id": string | null,"private": boolean,"reason": string | null,"reminded_at": string | null,"replaced_at": string | null,"replaced_by": string | null,"replaces": string | null,"sent_at": string,"sent_by": string,"signer_email": string | null,"signer_name": string,"signer_role": string,"status": string,"template_id": string,"template_version_id": string,"withdrawn_kind": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "answered_at"?: string | null,"contains_pay": boolean,"document_id"?: string | null,"due_on"?: string | null,"due_reminded_at"?: string | null,"ended_by"?: string | null,"id"?: string,"inbox_item_id": string,"is_contract": boolean,"kind": string,"name": string,"offer_id"?: string | null,"organisation_id": string,"policy_send_id"?: string | null,"private": boolean,"reason"?: string | null,"reminded_at"?: string | null,"replaced_at"?: string | null,"replaced_by"?: string | null,"replaces"?: string | null,"sent_at"?: string,"sent_by": string,"signer_email"?: string | null,"signer_name": string,"signer_role": string,"status"?: string,"template_id": string,"template_version_id": string,"withdrawn_kind"?: string | null,"worker_id": string
                  }
                  Update: {
                    "answered_at"?: string | null,"contains_pay"?: boolean,"document_id"?: string | null,"due_on"?: string | null,"due_reminded_at"?: string | null,"ended_by"?: string | null,"id"?: string,"inbox_item_id"?: string,"is_contract"?: boolean,"kind"?: string,"name"?: string,"offer_id"?: string | null,"organisation_id"?: string,"policy_send_id"?: string | null,"private"?: boolean,"reason"?: string | null,"reminded_at"?: string | null,"replaced_at"?: string | null,"replaced_by"?: string | null,"replaces"?: string | null,"sent_at"?: string,"sent_by"?: string,"signer_email"?: string | null,"signer_name"?: string,"signer_role"?: string,"status"?: string,"template_id"?: string,"template_version_id"?: string,"withdrawn_kind"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "letters_document_fkey"
      columns: ["organisation_id","document_id"]
isOneToOne: false
      referencedRelation: "worker_documents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letters_inbox_item_id_fkey"
      columns: ["inbox_item_id"]
isOneToOne: false
      referencedRelation: "inbox_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "letters_offer_fkey"
      columns: ["organisation_id","offer_id"]
isOneToOne: false
      referencedRelation: "job_offers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letters_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "letters_policy_fkey"
      columns: ["organisation_id","policy_send_id"]
isOneToOne: false
      referencedRelation: "policy_sends"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letters_replaced_by_fkey"
      columns: ["organisation_id","replaced_by"]
isOneToOne: false
      referencedRelation: "letters"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letters_replaces_fkey"
      columns: ["organisation_id","replaces"]
isOneToOne: false
      referencedRelation: "letters"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letters_template_fkey"
      columns: ["organisation_id","template_id"]
isOneToOne: false
      referencedRelation: "letter_templates"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letters_version_fkey"
      columns: ["organisation_id","template_version_id"]
isOneToOne: false
      referencedRelation: "letter_template_versions"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "letters_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"lira_question_packs": {
                  Row: {
                    "granted_at": string,"id": string,"invoice_id": string,"organisation_id": string,"questions": number,"valid_month": string
                  }
                  ComputedFields: never
                  Insert: {
                    "granted_at"?: string,"id"?: string,"invoice_id": string,"organisation_id": string,"questions": number,"valid_month": string
                  }
                  Update: {
                    "granted_at"?: string,"id"?: string,"invoice_id"?: string,"organisation_id"?: string,"questions"?: number,"valid_month"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "lira_question_packs_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "subscription_invoices"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"lira_usage": {
                  Row: {
                    "audience": string,"created_at": string,"finish_hash": string | null,"finished_at": string | null,"id": string,"input_tokens": number,"model": string | null,"organisation_id": string,"output_tokens": number,"status": string,"tool_calls": number,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "audience"?: string,"created_at"?: string,"finish_hash"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number,"model"?: string | null,"organisation_id": string,"output_tokens"?: number,"status"?: string,"tool_calls"?: number,"user_id": string
                  }
                  Update: {
                    "audience"?: string,"created_at"?: string,"finish_hash"?: string | null,"finished_at"?: string | null,"id"?: string,"input_tokens"?: number,"model"?: string | null,"organisation_id"?: string,"output_tokens"?: number,"status"?: string,"tool_calls"?: number,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "lira_usage_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"manager_branches": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"membership_id": string,"organisation_id": string,"site_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"membership_id": string,"organisation_id": string,"site_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"membership_id"?: string,"organisation_id"?: string,"site_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "manager_branches_membership_fk"
      columns: ["organisation_id","membership_id"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "manager_branches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "manager_branches_site_fk"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"manager_clock_links": {
                  Row: {
                    "accepted_at": string | null,"close_reason": string | null,"closed_at": string | null,"closed_by": string | null,"expires_at": string,"id": string,"manager_user_id": string,"membership_id": string,"organisation_id": string,"requested_at": string,"requested_by": string,"status": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"close_reason"?: string | null,"closed_at"?: string | null,"closed_by"?: string | null,"expires_at": string,"id"?: string,"manager_user_id": string,"membership_id": string,"organisation_id": string,"requested_at"?: string,"requested_by": string,"status"?: string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "accepted_at"?: string | null,"close_reason"?: string | null,"closed_at"?: string | null,"closed_by"?: string | null,"expires_at"?: string,"id"?: string,"manager_user_id"?: string,"membership_id"?: string,"organisation_id"?: string,"requested_at"?: string,"requested_by"?: string,"status"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "manager_clock_links_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "manager_clock_links_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"manager_email_preferences": {
                  Row: {
                    "daily_email": boolean,"id": string,"organisation_id": string,"set_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "daily_email"?: boolean,"id"?: string,"organisation_id": string,"set_at"?: string,"user_id": string
                  }
                  Update: {
                    "daily_email"?: boolean,"id"?: string,"organisation_id"?: string,"set_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "manager_email_preferences_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"manager_emails": {
                  Row: {
                    "created_at": string,"id": string,"kind": string,"organisation_id": string,"recipients": number,"ref_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"kind": string,"organisation_id": string,"recipients": number,"ref_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"kind"?: string,"organisation_id"?: string,"recipients"?: number,"ref_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "manager_emails_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"match_proposals": {
                  Row: {
                    "allocations": Json | null,"candidates": NonNullable<Json>,"client_id": string | null,"credit_kept_kobo": number,"id": string,"level": string,"made_at": string,"organisation_id": string,"reason": string,"rule_version": string,"statement_line_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "allocations"?: Json | null,"candidates": NonNullable<Json>,"client_id"?: string | null,"credit_kept_kobo"?: number,"id"?: string,"level": string,"made_at"?: string,"organisation_id": string,"reason": string,"rule_version": string,"statement_line_id": string
                  }
                  Update: {
                    "allocations"?: Json | null,"candidates"?: NonNullable<Json>,"client_id"?: string | null,"credit_kept_kobo"?: number,"id"?: string,"level"?: string,"made_at"?: string,"organisation_id"?: string,"reason"?: string,"rule_version"?: string,"statement_line_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "match_proposals_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "match_proposals_line_fkey"
      columns: ["organisation_id","statement_line_id"]
isOneToOne: false
      referencedRelation: "bank_statement_lines"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "match_proposals_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"membership_invites": {
                  Row: {
                    "accepted_at": string | null,"accepted_by": string | null,"created_at": string,"created_by": string | null,"custom_role_id": string | null,"custom_role_packs": (Database["public"]['Enums']["membership_role"])[] | null,"email": string,"expires_at": string,"id": string,"organisation_id": string,"owner_change_id": string | null,"provisioned": boolean,"revoked_at": string | null,"revoked_by": string | null,"role": Database["public"]['Enums']["membership_role"],"sent_at": string,"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"custom_role_id"?: string | null,"custom_role_packs"?: (Database["public"]['Enums']["membership_role"])[] | null,"email": string,"expires_at"?: string,"id"?: string,"organisation_id": string,"owner_change_id"?: string | null,"provisioned"?: boolean,"revoked_at"?: string | null,"revoked_by"?: string | null,"role": Database["public"]['Enums']["membership_role"],"sent_at"?: string,"token_hash": string
                  }
                  Update: {
                    "accepted_at"?: string | null,"accepted_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"custom_role_id"?: string | null,"custom_role_packs"?: (Database["public"]['Enums']["membership_role"])[] | null,"email"?: string,"expires_at"?: string,"id"?: string,"organisation_id"?: string,"owner_change_id"?: string | null,"provisioned"?: boolean,"revoked_at"?: string | null,"revoked_by"?: string | null,"role"?: Database["public"]['Enums']["membership_role"],"sent_at"?: string,"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "membership_invites_custom_role_fk"
      columns: ["organisation_id","custom_role_id"]
isOneToOne: false
      referencedRelation: "custom_roles"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "membership_invites_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "membership_invites_owner_change_id_fkey"
      columns: ["owner_change_id"]
isOneToOne: false
      referencedRelation: "owner_changes"
      referencedColumns: ["id"]
    }
                  ]
                },"memberships": {
                  Row: {
                    "approver_since": string | null,"branch_limited": boolean,"branch_notice_at": string | null,"branch_notice_by": string | null,"created_at": string,"created_by": string | null,"custom_role_id": string | null,"id": string,"organisation_id": string,"packs": (Database["public"]['Enums']["membership_role"])[],"payroll_approver_confirmed_at": string | null,"payroll_approver_confirmed_by": string | null,"role": Database["public"]['Enums']["membership_role"],"user_id": string,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "approver_since"?: string | null,"branch_limited"?: boolean,"branch_notice_at"?: string | null,"branch_notice_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"custom_role_id"?: string | null,"id"?: string,"organisation_id": string,"packs"?: (Database["public"]['Enums']["membership_role"])[],"payroll_approver_confirmed_at"?: string | null,"payroll_approver_confirmed_by"?: string | null,"role": Database["public"]['Enums']["membership_role"],"user_id": string,"worker_id"?: string | null
                  }
                  Update: {
                    "approver_since"?: string | null,"branch_limited"?: boolean,"branch_notice_at"?: string | null,"branch_notice_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"custom_role_id"?: string | null,"id"?: string,"organisation_id"?: string,"packs"?: (Database["public"]['Enums']["membership_role"])[],"payroll_approver_confirmed_at"?: string | null,"payroll_approver_confirmed_by"?: string | null,"role"?: Database["public"]['Enums']["membership_role"],"user_id"?: string,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "memberships_custom_role_fk"
      columns: ["organisation_id","custom_role_id"]
isOneToOne: false
      referencedRelation: "custom_roles"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "memberships_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "memberships_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"offboarding_policies": {
                  Row: {
                    "created_at": string,"created_by": string | null,"effective_from": string,"effective_to": string | null,"id": string,"organisation_id": string,"preset": string,"probation_notice_days": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"effective_from": string,"effective_to"?: string | null,"id"?: string,"organisation_id": string,"preset"?: string,"probation_notice_days"?: number,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"effective_from"?: string,"effective_to"?: string | null,"id"?: string,"organisation_id"?: string,"preset"?: string,"probation_notice_days"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "offboarding_policies_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"office_pay_rules": {
                  Row: {
                    "created_at": string,"created_by": string,"effective_from": string,"follows": string,"id": string,"organisation_id": string,"site_id": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"effective_from": string,"follows": string,"id"?: string,"organisation_id": string,"site_id": string,"version": number
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"effective_from"?: string,"follows"?: string,"id"?: string,"organisation_id"?: string,"site_id"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "office_pay_rules_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "office_pay_rules_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"official_holidays": {
                  Row: {
                    "created_at": string,"entry": string,"holiday_date": string | null,"id": string,"name": string | null,"reason": string | null,"recorded_by": string,"scope": string | null,"source": string | null,"state_key": string | null,"withdraws_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"entry": string,"holiday_date"?: string | null,"id"?: string,"name"?: string | null,"reason"?: string | null,"recorded_by": string,"scope"?: string | null,"source"?: string | null,"state_key"?: string | null,"withdraws_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"entry"?: string,"holiday_date"?: string | null,"id"?: string,"name"?: string | null,"reason"?: string | null,"recorded_by"?: string,"scope"?: string | null,"source"?: string | null,"state_key"?: string | null,"withdraws_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "official_holidays_withdraws_id_fkey"
      columns: ["withdraws_id"]
isOneToOne: true
      referencedRelation: "official_holidays"
      referencedColumns: ["id"]
    }
                  ]
                },"onboarding_invites": {
                  Row: {
                    "account_name": string | null,"annual_rent_declared_kobo": number | null,"bank_account_digest": string | null,"bank_account_enc": string | null,"bank_account_last4": string | null,"bank_code": string | null,"bank_name": string | null,"created_at": string,"created_by": string,"currency": string,"date_of_birth": string | null,"decided_at": string | null,"decided_by": string | null,"department_id": string | null,"email": string,"expires_at": string,"first_name": string | null,"home_address": string | null,"id": string,"job_title": string | null,"last_name": string | null,"line_manager_membership_id": string | null,"line_manager_worker_id": string | null,"location_consent_at": string | null,"location_consent_version": string | null,"membership_id": string | null,"next_of_kin_name": string | null,"next_of_kin_phone": string | null,"nhf_number_enc": string | null,"nhf_number_last4": string | null,"nhf_opt_in": boolean,"nin_enc": string | null,"nin_last4": string | null,"on_payroll": boolean,"opened_at": string | null,"organisation_id": string,"pfa_name": string | null,"phone": string | null,"role": string,"rsa_pin_enc": string | null,"rsa_pin_last4": string | null,"selfie_consent_at": string | null,"selfie_consent_version": string | null,"sent_at": string,"status": string,"submitted_at": string | null,"tax_state": string | null,"token_hash": string,"user_id": string | null,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "account_name"?: string | null,"annual_rent_declared_kobo"?: number | null,"bank_account_digest"?: string | null,"bank_account_enc"?: string | null,"bank_account_last4"?: string | null,"bank_code"?: string | null,"bank_name"?: string | null,"created_at"?: string,"created_by": string,"currency"?: string,"date_of_birth"?: string | null,"decided_at"?: string | null,"decided_by"?: string | null,"department_id"?: string | null,"email": string,"expires_at"?: string,"first_name"?: string | null,"home_address"?: string | null,"id"?: string,"job_title"?: string | null,"last_name"?: string | null,"line_manager_membership_id"?: string | null,"line_manager_worker_id"?: string | null,"location_consent_at"?: string | null,"location_consent_version"?: string | null,"membership_id"?: string | null,"next_of_kin_name"?: string | null,"next_of_kin_phone"?: string | null,"nhf_number_enc"?: string | null,"nhf_number_last4"?: string | null,"nhf_opt_in"?: boolean,"nin_enc"?: string | null,"nin_last4"?: string | null,"on_payroll"?: boolean,"opened_at"?: string | null,"organisation_id": string,"pfa_name"?: string | null,"phone"?: string | null,"role": string,"rsa_pin_enc"?: string | null,"rsa_pin_last4"?: string | null,"selfie_consent_at"?: string | null,"selfie_consent_version"?: string | null,"sent_at"?: string,"status"?: string,"submitted_at"?: string | null,"tax_state"?: string | null,"token_hash": string,"user_id"?: string | null,"worker_id"?: string | null
                  }
                  Update: {
                    "account_name"?: string | null,"annual_rent_declared_kobo"?: number | null,"bank_account_digest"?: string | null,"bank_account_enc"?: string | null,"bank_account_last4"?: string | null,"bank_code"?: string | null,"bank_name"?: string | null,"created_at"?: string,"created_by"?: string,"currency"?: string,"date_of_birth"?: string | null,"decided_at"?: string | null,"decided_by"?: string | null,"department_id"?: string | null,"email"?: string,"expires_at"?: string,"first_name"?: string | null,"home_address"?: string | null,"id"?: string,"job_title"?: string | null,"last_name"?: string | null,"line_manager_membership_id"?: string | null,"line_manager_worker_id"?: string | null,"location_consent_at"?: string | null,"location_consent_version"?: string | null,"membership_id"?: string | null,"next_of_kin_name"?: string | null,"next_of_kin_phone"?: string | null,"nhf_number_enc"?: string | null,"nhf_number_last4"?: string | null,"nhf_opt_in"?: boolean,"nin_enc"?: string | null,"nin_last4"?: string | null,"on_payroll"?: boolean,"opened_at"?: string | null,"organisation_id"?: string,"pfa_name"?: string | null,"phone"?: string | null,"role"?: string,"rsa_pin_enc"?: string | null,"rsa_pin_last4"?: string | null,"selfie_consent_at"?: string | null,"selfie_consent_version"?: string | null,"sent_at"?: string,"status"?: string,"submitted_at"?: string | null,"tax_state"?: string | null,"token_hash"?: string,"user_id"?: string | null,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "onboarding_invites_department_fkey"
      columns: ["organisation_id","department_id"]
isOneToOne: false
      referencedRelation: "departments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "onboarding_invites_line_manager_membership_fkey"
      columns: ["organisation_id","line_manager_membership_id"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "onboarding_invites_line_manager_worker_fkey"
      columns: ["organisation_id","line_manager_worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "onboarding_invites_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "onboarding_invites_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"organisation_bank_accounts": {
                  Row: {
                    "account_name": string,"activated_at": string | null,"applied_notified_at": string | null,"applies_after": string | null,"approved_by": string | null,"approved_notified_at": string | null,"bank_account_digest": string | null,"bank_account_enc": string,"bank_account_last4": string,"bank_code": string | null,"bank_lookup_id": string | null,"bank_name": string,"cancelled_at": string | null,"cancelled_by": string | null,"created_at": string,"decided_at": string | null,"decision_note": string | null,"id": string,"name_check": Database["public"]['Enums']["bank_name_check"] | null,"name_check_expected": string | null,"name_check_reason": string | null,"name_check_source": string | null,"new_approver_hold": boolean,"organisation_id": string,"reason": string | null,"rejected_by": string | null,"requested_by": string,"requested_notified_at": string | null,"retired_at": string | null,"single_approver": boolean,"solo_change": boolean,"status": Database["public"]['Enums']["org_bank_account_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_name": string,"activated_at"?: string | null,"applied_notified_at"?: string | null,"applies_after"?: string | null,"approved_by"?: string | null,"approved_notified_at"?: string | null,"bank_account_digest"?: string | null,"bank_account_enc": string,"bank_account_last4": string,"bank_code"?: string | null,"bank_lookup_id"?: string | null,"bank_name": string,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"decided_at"?: string | null,"decision_note"?: string | null,"id"?: string,"name_check"?: Database["public"]['Enums']["bank_name_check"] | null,"name_check_expected"?: string | null,"name_check_reason"?: string | null,"name_check_source"?: string | null,"new_approver_hold"?: boolean,"organisation_id": string,"reason"?: string | null,"rejected_by"?: string | null,"requested_by"?: string,"requested_notified_at"?: string | null,"retired_at"?: string | null,"single_approver"?: boolean,"solo_change"?: boolean,"status"?: Database["public"]['Enums']["org_bank_account_status"],"updated_at"?: string
                  }
                  Update: {
                    "account_name"?: string,"activated_at"?: string | null,"applied_notified_at"?: string | null,"applies_after"?: string | null,"approved_by"?: string | null,"approved_notified_at"?: string | null,"bank_account_digest"?: string | null,"bank_account_enc"?: string,"bank_account_last4"?: string,"bank_code"?: string | null,"bank_lookup_id"?: string | null,"bank_name"?: string,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"decided_at"?: string | null,"decision_note"?: string | null,"id"?: string,"name_check"?: Database["public"]['Enums']["bank_name_check"] | null,"name_check_expected"?: string | null,"name_check_reason"?: string | null,"name_check_source"?: string | null,"new_approver_hold"?: boolean,"organisation_id"?: string,"reason"?: string | null,"rejected_by"?: string | null,"requested_by"?: string,"requested_notified_at"?: string | null,"retired_at"?: string | null,"single_approver"?: boolean,"solo_change"?: boolean,"status"?: Database["public"]['Enums']["org_bank_account_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "organisation_bank_accounts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"organisations": {
                  Row: {
                    "address": string | null,"alert_work_from": string,"alert_work_to": string,"app_mode": string,"auto_email_receipts": boolean,"billing_enabled": boolean,"bills_need_request": boolean,"brief_mode": string,"brief_time": string,"business_type": string,"buying_enabled": boolean,"chat_groups": NonNullable<Json>,"chat_mode": string,"checklists_enabled": boolean,"company_code": string,"contractors_enabled": boolean,"costs_enabled": boolean,"created_at": string,"created_by": string | null,"default_work_days": (number)[],"documents_enabled": boolean,"equipment_enabled": boolean,"expected_workers": number | null,"goals_enabled": boolean,"head_office_state": string | null,"headcount_enabled": boolean,"health_plans_enabled": boolean,"hiring_enabled": boolean,"hourly_rate_divisor_days": number,"id": string,"industry": string | null,"invoice_email": string | null,"invoice_number_start": number,"itf_remit_day": number | null,"late_grace_minutes": number,"leave_accrual": string,"leave_borrow_days": number | null,"leave_half_days": boolean,"legal_name": string | null,"letters_enabled": boolean,"lira_enabled": boolean,"logo_path": string | null,"modules_locked": (string)[],"name": string,"nhf_remit_day": number | null,"no_show_after_minutes": number,"nsitf_remit_day": number | null,"pay_cycle_start_day": number,"pay_day": number,"pay_grades_enabled": boolean,"pay_reviews_enabled": boolean,"paye_remit_day": number | null,"payment_terms_days": number,"payroll_enabled": boolean,"people_enabled": boolean,"people_word": string | null,"phone": string | null,"place_word": string | null,"plan": string,"project_tools": string,"projects_enabled": boolean,"purchase_first_approver_id": string | null,"rc_number": string | null,"reminders_on": (string)[],"revenue_enabled": boolean,"reviews_enabled": boolean,"setup_completed_at": string | null,"setup_step": number,"shift_swap_notice_hours": number,"shift_swaps_enabled": boolean,"shifts_enabled": boolean,"staff_parts_used": (string)[],"standard_shift_minutes": number,"stores_enabled": boolean,"surveys_enabled": boolean,"tablet_clock_in_enabled": boolean,"timezone": string,"tin": string | null,"trading_name": string | null,"training_enabled": boolean,"updated_at": string,"vat_registered": boolean,"vat_registered_from": string | null,"weekly_pay_enabled": boolean,"work_days_per_week": number
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"alert_work_from"?: string,"alert_work_to"?: string,"app_mode"?: string,"auto_email_receipts"?: boolean,"billing_enabled"?: boolean,"bills_need_request"?: boolean,"brief_mode"?: string,"brief_time"?: string,"business_type"?: string,"buying_enabled"?: boolean,"chat_groups"?: NonNullable<Json>,"chat_mode"?: string,"checklists_enabled"?: boolean,"company_code": string,"contractors_enabled"?: boolean,"costs_enabled"?: boolean,"created_at"?: string,"created_by"?: string | null,"default_work_days"?: (number)[],"documents_enabled"?: boolean,"equipment_enabled"?: boolean,"expected_workers"?: number | null,"goals_enabled"?: boolean,"head_office_state"?: string | null,"headcount_enabled"?: boolean,"health_plans_enabled"?: boolean,"hiring_enabled"?: boolean,"hourly_rate_divisor_days"?: number,"id"?: string,"industry"?: string | null,"invoice_email"?: string | null,"invoice_number_start"?: number,"itf_remit_day"?: number | null,"late_grace_minutes"?: number,"leave_accrual"?: string,"leave_borrow_days"?: number | null,"leave_half_days"?: boolean,"legal_name"?: string | null,"letters_enabled"?: boolean,"lira_enabled"?: boolean,"logo_path"?: string | null,"modules_locked"?: (string)[],"name": string,"nhf_remit_day"?: number | null,"no_show_after_minutes"?: number,"nsitf_remit_day"?: number | null,"pay_cycle_start_day"?: number,"pay_day"?: number,"pay_grades_enabled"?: boolean,"pay_reviews_enabled"?: boolean,"paye_remit_day"?: number | null,"payment_terms_days"?: number,"payroll_enabled"?: boolean,"people_enabled"?: boolean,"people_word"?: string | null,"phone"?: string | null,"place_word"?: string | null,"plan"?: string,"project_tools"?: string,"projects_enabled"?: boolean,"purchase_first_approver_id"?: string | null,"rc_number"?: string | null,"reminders_on"?: (string)[],"revenue_enabled"?: boolean,"reviews_enabled"?: boolean,"setup_completed_at"?: string | null,"setup_step"?: number,"shift_swap_notice_hours"?: number,"shift_swaps_enabled"?: boolean,"shifts_enabled"?: boolean,"staff_parts_used"?: (string)[],"standard_shift_minutes"?: number,"stores_enabled"?: boolean,"surveys_enabled"?: boolean,"tablet_clock_in_enabled"?: boolean,"timezone"?: string,"tin"?: string | null,"trading_name"?: string | null,"training_enabled"?: boolean,"updated_at"?: string,"vat_registered"?: boolean,"vat_registered_from"?: string | null,"weekly_pay_enabled"?: boolean,"work_days_per_week"?: number
                  }
                  Update: {
                    "address"?: string | null,"alert_work_from"?: string,"alert_work_to"?: string,"app_mode"?: string,"auto_email_receipts"?: boolean,"billing_enabled"?: boolean,"bills_need_request"?: boolean,"brief_mode"?: string,"brief_time"?: string,"business_type"?: string,"buying_enabled"?: boolean,"chat_groups"?: NonNullable<Json>,"chat_mode"?: string,"checklists_enabled"?: boolean,"company_code"?: string,"contractors_enabled"?: boolean,"costs_enabled"?: boolean,"created_at"?: string,"created_by"?: string | null,"default_work_days"?: (number)[],"documents_enabled"?: boolean,"equipment_enabled"?: boolean,"expected_workers"?: number | null,"goals_enabled"?: boolean,"head_office_state"?: string | null,"headcount_enabled"?: boolean,"health_plans_enabled"?: boolean,"hiring_enabled"?: boolean,"hourly_rate_divisor_days"?: number,"id"?: string,"industry"?: string | null,"invoice_email"?: string | null,"invoice_number_start"?: number,"itf_remit_day"?: number | null,"late_grace_minutes"?: number,"leave_accrual"?: string,"leave_borrow_days"?: number | null,"leave_half_days"?: boolean,"legal_name"?: string | null,"letters_enabled"?: boolean,"lira_enabled"?: boolean,"logo_path"?: string | null,"modules_locked"?: (string)[],"name"?: string,"nhf_remit_day"?: number | null,"no_show_after_minutes"?: number,"nsitf_remit_day"?: number | null,"pay_cycle_start_day"?: number,"pay_day"?: number,"pay_grades_enabled"?: boolean,"pay_reviews_enabled"?: boolean,"paye_remit_day"?: number | null,"payment_terms_days"?: number,"payroll_enabled"?: boolean,"people_enabled"?: boolean,"people_word"?: string | null,"phone"?: string | null,"place_word"?: string | null,"plan"?: string,"project_tools"?: string,"projects_enabled"?: boolean,"purchase_first_approver_id"?: string | null,"rc_number"?: string | null,"reminders_on"?: (string)[],"revenue_enabled"?: boolean,"reviews_enabled"?: boolean,"setup_completed_at"?: string | null,"setup_step"?: number,"shift_swap_notice_hours"?: number,"shift_swaps_enabled"?: boolean,"shifts_enabled"?: boolean,"staff_parts_used"?: (string)[],"standard_shift_minutes"?: number,"stores_enabled"?: boolean,"surveys_enabled"?: boolean,"tablet_clock_in_enabled"?: boolean,"timezone"?: string,"tin"?: string | null,"trading_name"?: string | null,"training_enabled"?: boolean,"updated_at"?: string,"vat_registered"?: boolean,"vat_registered_from"?: string | null,"weekly_pay_enabled"?: boolean,"work_days_per_week"?: number
                  }
                  Relationships: [
                    
                  ]
                },"overhead_rules": {
                  Row: {
                    "basis": string,"category_id": string | null,"created_at": string,"created_by": string | null,"effective_from": string,"effective_to": string | null,"id": string,"organisation_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "basis": string,"category_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"effective_from": string,"effective_to"?: string | null,"id"?: string,"organisation_id": string,"updated_at"?: string
                  }
                  Update: {
                    "basis"?: string,"category_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"effective_from"?: string,"effective_to"?: string | null,"id"?: string,"organisation_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "overhead_rules_category_fkey"
      columns: ["organisation_id","category_id"]
isOneToOne: false
      referencedRelation: "cost_categories"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "overhead_rules_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"owner_changes": {
                  Row: {
                    "approved_by": string | null,"cancel_reason": string | null,"cancelled_by": string | null,"created_at": string,"decided_at": string | null,"id": string,"invite_email": string | null,"kind": Database["public"]['Enums']["owner_change_kind"],"new_role": Database["public"]['Enums']["membership_role"] | null,"organisation_id": string,"owners_at_request": number,"reason": string | null,"rejected_by": string | null,"requested_by": string,"single_owner": boolean,"status": Database["public"]['Enums']["owner_change_status"],"target_membership_id": string | null,"target_user_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "approved_by"?: string | null,"cancel_reason"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"decided_at"?: string | null,"id"?: string,"invite_email"?: string | null,"kind": Database["public"]['Enums']["owner_change_kind"],"new_role"?: Database["public"]['Enums']["membership_role"] | null,"organisation_id": string,"owners_at_request": number,"reason"?: string | null,"rejected_by"?: string | null,"requested_by"?: string,"single_owner"?: boolean,"status"?: Database["public"]['Enums']["owner_change_status"],"target_membership_id"?: string | null,"target_user_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "approved_by"?: string | null,"cancel_reason"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"decided_at"?: string | null,"id"?: string,"invite_email"?: string | null,"kind"?: Database["public"]['Enums']["owner_change_kind"],"new_role"?: Database["public"]['Enums']["membership_role"] | null,"organisation_id"?: string,"owners_at_request"?: number,"reason"?: string | null,"rejected_by"?: string | null,"requested_by"?: string,"single_owner"?: boolean,"status"?: Database["public"]['Enums']["owner_change_status"],"target_membership_id"?: string | null,"target_user_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "owner_changes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"patrol_schedules": {
                  Row: {
                    "checkpoint_ids": (string)[] | null,"created_at": string,"created_by": string | null,"days_of_week": (number)[],"effective_from": string,"effective_to": string | null,"end_time": string,"every_minutes": number,"grace_minutes": number,"id": string,"organisation_id": string,"site_id": string,"start_time": string,"updated_at": string,"window_minutes": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "checkpoint_ids"?: (string)[] | null,"created_at"?: string,"created_by"?: string | null,"days_of_week": (number)[],"effective_from": string,"effective_to"?: string | null,"end_time": string,"every_minutes": number,"grace_minutes"?: number,"id"?: string,"organisation_id": string,"site_id": string,"start_time": string,"updated_at"?: string,"window_minutes"?: never
                  }
                  Update: {
                    "checkpoint_ids"?: (string)[] | null,"created_at"?: string,"created_by"?: string | null,"days_of_week"?: (number)[],"effective_from"?: string,"effective_to"?: string | null,"end_time"?: string,"every_minutes"?: number,"grace_minutes"?: number,"id"?: string,"organisation_id"?: string,"site_id"?: string,"start_time"?: string,"updated_at"?: string,"window_minutes"?: never
                  }
                  Relationships: [
                    {
      foreignKeyName: "patrol_schedules_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "patrol_schedules_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"pay_grade_assignments": {
                  Row: {
                    "created_at": string,"created_by": string | null,"effective_from": string,"grade_id": string,"id": string,"organisation_id": string,"pay_rate_id": string,"step": number,"step_version_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"effective_from": string,"grade_id": string,"id"?: string,"organisation_id": string,"pay_rate_id": string,"step": number,"step_version_id": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"effective_from"?: string,"grade_id"?: string,"id"?: string,"organisation_id"?: string,"pay_rate_id"?: string,"step"?: number,"step_version_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pay_grade_assignments_grade_fkey"
      columns: ["organisation_id","grade_id"]
isOneToOne: false
      referencedRelation: "pay_grades"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "pay_grade_assignments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pay_grade_assignments_pay_rate_id_fkey"
      columns: ["pay_rate_id"]
isOneToOne: true
      referencedRelation: "pay_rates"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pay_grade_assignments_version_fkey"
      columns: ["organisation_id","step_version_id"]
isOneToOne: false
      referencedRelation: "pay_grade_steps"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "pay_grade_assignments_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"pay_grade_changes": {
                  Row: {
                    "basic_kobo": number,"created_at": string,"currency": string,"decided_at": string | null,"decided_by": string | null,"effective_from": string,"grade_id": string,"housing_kobo": number,"id": string,"items": NonNullable<Json>,"organisation_id": string,"other_allowances_kobo": number,"proposed_by": string,"status": string,"step": number,"transport_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "basic_kobo": number,"created_at"?: string,"currency"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"effective_from": string,"grade_id": string,"housing_kobo": number,"id"?: string,"items"?: NonNullable<Json>,"organisation_id": string,"other_allowances_kobo": number,"proposed_by": string,"status"?: string,"step": number,"transport_kobo": number
                  }
                  Update: {
                    "basic_kobo"?: number,"created_at"?: string,"currency"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"effective_from"?: string,"grade_id"?: string,"housing_kobo"?: number,"id"?: string,"items"?: NonNullable<Json>,"organisation_id"?: string,"other_allowances_kobo"?: number,"proposed_by"?: string,"status"?: string,"step"?: number,"transport_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "pay_grade_changes_grade_fkey"
      columns: ["organisation_id","grade_id"]
isOneToOne: false
      referencedRelation: "pay_grades"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "pay_grade_changes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"pay_grade_steps": {
                  Row: {
                    "basic_kobo": number,"created_at": string,"created_by": string | null,"currency": string,"effective_from": string,"grade_id": string,"housing_kobo": number,"id": string,"items": NonNullable<Json>,"organisation_id": string,"other_allowances_kobo": number,"step": number,"transport_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "basic_kobo": number,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"effective_from": string,"grade_id": string,"housing_kobo": number,"id"?: string,"items"?: NonNullable<Json>,"organisation_id": string,"other_allowances_kobo": number,"step": number,"transport_kobo": number
                  }
                  Update: {
                    "basic_kobo"?: number,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"effective_from"?: string,"grade_id"?: string,"housing_kobo"?: number,"id"?: string,"items"?: NonNullable<Json>,"organisation_id"?: string,"other_allowances_kobo"?: number,"step"?: number,"transport_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "pay_grade_steps_grade_fkey"
      columns: ["organisation_id","grade_id"]
isOneToOne: false
      referencedRelation: "pay_grades"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "pay_grade_steps_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"pay_grades": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"name": string,"organisation_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name": string,"organisation_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name"?: string,"organisation_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pay_grades_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"pay_items": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"name": string,"organisation_id": string,"pensionable": boolean,"retired_at": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name": string,"organisation_id": string,"pensionable"?: boolean,"retired_at"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"name"?: string,"organisation_id"?: string,"pensionable"?: boolean,"retired_at"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "pay_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"pay_rate_items": {
                  Row: {
                    "amount_kobo": number,"created_at": string,"created_by": string | null,"currency": string,"id": string,"organisation_id": string,"pay_item_id": string,"pay_rate_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"id"?: string,"organisation_id": string,"pay_item_id": string,"pay_rate_id": string,"worker_id": string
                  }
                  Update: {
                    "amount_kobo"?: number,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"id"?: string,"organisation_id"?: string,"pay_item_id"?: string,"pay_rate_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pay_rate_items_item_fkey"
      columns: ["organisation_id","pay_item_id"]
isOneToOne: false
      referencedRelation: "pay_items"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "pay_rate_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pay_rate_items_pay_rate_id_fkey"
      columns: ["pay_rate_id"]
isOneToOne: false
      referencedRelation: "pay_rates"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pay_rate_items_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"pay_rates": {
                  Row: {
                    "basic_kobo": number | null,"created_at": string,"created_by": string | null,"currency": string,"daily_rate_kobo": number | null,"effective_from": string,"effective_to": string | null,"hourly_rate_kobo": number | null,"housing_kobo": number | null,"id": string,"organisation_id": string,"other_allowances_kobo": number | null,"pay_type": Database["public"]['Enums']["pay_type"],"transport_kobo": number | null,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "basic_kobo"?: number | null,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"daily_rate_kobo"?: number | null,"effective_from": string,"effective_to"?: string | null,"hourly_rate_kobo"?: number | null,"housing_kobo"?: number | null,"id"?: string,"organisation_id": string,"other_allowances_kobo"?: number | null,"pay_type": Database["public"]['Enums']["pay_type"],"transport_kobo"?: number | null,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "basic_kobo"?: number | null,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"daily_rate_kobo"?: number | null,"effective_from"?: string,"effective_to"?: string | null,"hourly_rate_kobo"?: number | null,"housing_kobo"?: number | null,"id"?: string,"organisation_id"?: string,"other_allowances_kobo"?: number | null,"pay_type"?: Database["public"]['Enums']["pay_type"],"transport_kobo"?: number | null,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pay_rates_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pay_rates_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"pay_review_people": {
                  Row: {
                    "created_at": string,"currency": string,"id": string,"new_monthly_kobo": number | null,"new_rate": NonNullable<Json>,"now_monthly_kobo": number | null,"now_rate": NonNullable<Json>,"organisation_id": string,"pay_rate_id": string,"pay_type": Database["public"]['Enums']["pay_type"],"review_id": string,"worker_id": string,"written_rate_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"currency"?: string,"id"?: string,"new_monthly_kobo"?: number | null,"new_rate": NonNullable<Json>,"now_monthly_kobo"?: number | null,"now_rate": NonNullable<Json>,"organisation_id": string,"pay_rate_id": string,"pay_type": Database["public"]['Enums']["pay_type"],"review_id": string,"worker_id": string,"written_rate_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"currency"?: string,"id"?: string,"new_monthly_kobo"?: number | null,"new_rate"?: NonNullable<Json>,"now_monthly_kobo"?: number | null,"now_rate"?: NonNullable<Json>,"organisation_id"?: string,"pay_rate_id"?: string,"pay_type"?: Database["public"]['Enums']["pay_type"],"review_id"?: string,"worker_id"?: string,"written_rate_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "pay_review_people_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "pay_review_people_review_fkey"
      columns: ["organisation_id","review_id"]
isOneToOne: false
      referencedRelation: "pay_reviews"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "pay_review_people_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"pay_reviews": {
                  Row: {
                    "amount_kobo": number | null,"created_at": string,"currency": string,"decided_at": string | null,"decided_by": string | null,"effective_from": string,"id": string,"method": string,"monthly_new_kobo": number,"monthly_now_kobo": number,"organisation_id": string,"people_count": number,"percent_bps": number | null,"proposed_by": string,"status": string,"title": string,"unpriced_count": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo"?: number | null,"created_at"?: string,"currency"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"effective_from": string,"id"?: string,"method": string,"monthly_new_kobo": number,"monthly_now_kobo": number,"organisation_id": string,"people_count": number,"percent_bps"?: number | null,"proposed_by": string,"status"?: string,"title": string,"unpriced_count": number
                  }
                  Update: {
                    "amount_kobo"?: number | null,"created_at"?: string,"currency"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"effective_from"?: string,"id"?: string,"method"?: string,"monthly_new_kobo"?: number,"monthly_now_kobo"?: number,"organisation_id"?: string,"people_count"?: number,"percent_bps"?: number | null,"proposed_by"?: string,"status"?: string,"title"?: string,"unpriced_count"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "pay_reviews_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"payment_allocations": {
                  Row: {
                    "actor_id": string | null,"amount_kobo": number,"client_id": string,"confirmation": string,"created_at": string,"currency": string,"entry": string,"id": string,"invoice_id": string,"organisation_id": string,"payment_id": string | null,"reason": string | null,"reverses_id": string | null,"source": string,"vat_withheld_kobo": number,"wht_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"amount_kobo": number,"client_id": string,"confirmation": string,"created_at"?: string,"currency"?: string,"entry": string,"id"?: string,"invoice_id": string,"organisation_id": string,"payment_id"?: string | null,"reason"?: string | null,"reverses_id"?: string | null,"source": string,"vat_withheld_kobo"?: number,"wht_kobo"?: number
                  }
                  Update: {
                    "actor_id"?: string | null,"amount_kobo"?: number,"client_id"?: string,"confirmation"?: string,"created_at"?: string,"currency"?: string,"entry"?: string,"id"?: string,"invoice_id"?: string,"organisation_id"?: string,"payment_id"?: string | null,"reason"?: string | null,"reverses_id"?: string | null,"source"?: string,"vat_withheld_kobo"?: number,"wht_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "payment_allocations_invoice_fkey"
      columns: ["organisation_id","invoice_id","client_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "payment_allocations_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payment_allocations_payment_fkey"
      columns: ["organisation_id","payment_id","client_id"]
isOneToOne: false
      referencedRelation: "payment_facts"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "payment_allocations_payment_fkey"
      columns: ["organisation_id","payment_id","client_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "payment_allocations_reverses_fkey"
      columns: ["organisation_id","reverses_id"]
isOneToOne: false
      referencedRelation: "payment_allocations"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payments": {
                  Row: {
                    "amount_kobo": number,"client_id": string,"confirmation": string,"confirmed_by": string | null,"created_at": string,"currency": string,"id": string,"method": string | null,"organisation_bank_account_id": string | null,"organisation_id": string,"reason": string | null,"rule_version": string | null,"source": string,"statement_line_id": string | null,"value_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"client_id": string,"confirmation": string,"confirmed_by"?: string | null,"created_at"?: string,"currency"?: string,"id"?: string,"method"?: string | null,"organisation_bank_account_id"?: string | null,"organisation_id": string,"reason"?: string | null,"rule_version"?: string | null,"source"?: string,"statement_line_id"?: string | null,"value_date": string
                  }
                  Update: {
                    "amount_kobo"?: number,"client_id"?: string,"confirmation"?: string,"confirmed_by"?: string | null,"created_at"?: string,"currency"?: string,"id"?: string,"method"?: string | null,"organisation_bank_account_id"?: string | null,"organisation_id"?: string,"reason"?: string | null,"rule_version"?: string | null,"source"?: string,"statement_line_id"?: string | null,"value_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payments_account_fkey"
      columns: ["organisation_id","organisation_bank_account_id"]
isOneToOne: false
      referencedRelation: "organisation_bank_accounts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payments_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payments_line_fkey"
      columns: ["organisation_id","statement_line_id"]
isOneToOne: false
      referencedRelation: "bank_statement_lines"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"payout_batches": {
                  Row: {
                    "bank_format": string,"created_at": string,"currency": string,"file_bytes": number,"file_path": string,"file_sha256": string,"id": string,"item_count": number,"left_out_count": number,"left_out_kobo": number,"made_by": string,"organisation_id": string,"run_id": string,"status": string,"total_kobo": number,"void_reason": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "bank_format": string,"created_at"?: string,"currency"?: string,"file_bytes": number,"file_path": string,"file_sha256": string,"id"?: string,"item_count": number,"left_out_count": number,"left_out_kobo": number,"made_by": string,"organisation_id": string,"run_id": string,"status"?: string,"total_kobo": number,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "bank_format"?: string,"created_at"?: string,"currency"?: string,"file_bytes"?: number,"file_path"?: string,"file_sha256"?: string,"id"?: string,"item_count"?: number,"left_out_count"?: number,"left_out_kobo"?: number,"made_by"?: string,"organisation_id"?: string,"run_id"?: string,"status"?: string,"total_kobo"?: number,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "payout_batches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payout_batches_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payout_item_matches": {
                  Row: {
                    "actor_id": string | null,"amount_kobo": number,"basis": string,"batch_id": string | null,"confirmation": string,"created_at": string,"currency": string,"entry": string,"group_id": string,"id": string,"organisation_id": string,"payout_item_id": string | null,"payout_supplement_item_id": string | null,"reason": string,"reverses_id": string | null,"rule_version": string | null,"run_id": string,"statement_line_id": string | null,"supplement_id": string | null,"value_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"amount_kobo": number,"basis": string,"batch_id"?: string | null,"confirmation": string,"created_at"?: string,"currency"?: string,"entry": string,"group_id": string,"id"?: string,"organisation_id": string,"payout_item_id"?: string | null,"payout_supplement_item_id"?: string | null,"reason": string,"reverses_id"?: string | null,"rule_version"?: string | null,"run_id": string,"statement_line_id"?: string | null,"supplement_id"?: string | null,"value_date": string
                  }
                  Update: {
                    "actor_id"?: string | null,"amount_kobo"?: number,"basis"?: string,"batch_id"?: string | null,"confirmation"?: string,"created_at"?: string,"currency"?: string,"entry"?: string,"group_id"?: string,"id"?: string,"organisation_id"?: string,"payout_item_id"?: string | null,"payout_supplement_item_id"?: string | null,"reason"?: string,"reverses_id"?: string | null,"rule_version"?: string | null,"run_id"?: string,"statement_line_id"?: string | null,"supplement_id"?: string | null,"value_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payout_item_matches_batch_fkey"
      columns: ["organisation_id","batch_id"]
isOneToOne: false
      referencedRelation: "payout_batches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_item_matches_item_fkey"
      columns: ["organisation_id","payout_item_id"]
isOneToOne: false
      referencedRelation: "payout_items"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_item_matches_line_fkey"
      columns: ["organisation_id","statement_line_id"]
isOneToOne: false
      referencedRelation: "bank_statement_lines"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_item_matches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payout_item_matches_reverses_fkey"
      columns: ["organisation_id","reverses_id"]
isOneToOne: false
      referencedRelation: "payout_item_matches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_item_matches_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_item_matches_supplement_fkey"
      columns: ["organisation_id","supplement_id"]
isOneToOne: false
      referencedRelation: "payout_supplements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_item_matches_supplement_item_fkey"
      columns: ["organisation_id","payout_supplement_item_id"]
isOneToOne: false
      referencedRelation: "payout_supplement_items"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payout_items": {
                  Row: {
                    "account_name": string | null,"amount_kobo": number,"bank_account_last4": string | null,"bank_code": string | null,"bank_code_from_name": boolean,"bank_detail_change_id": string | null,"bank_name": string | null,"batch_id": string,"created_at": string,"currency": string,"id": string,"left_out_reason": string | null,"organisation_id": string,"payslip_id": string,"position": number,"run_id": string,"status": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_name"?: string | null,"amount_kobo": number,"bank_account_last4"?: string | null,"bank_code"?: string | null,"bank_code_from_name"?: boolean,"bank_detail_change_id"?: string | null,"bank_name"?: string | null,"batch_id": string,"created_at"?: string,"currency"?: string,"id"?: string,"left_out_reason"?: string | null,"organisation_id": string,"payslip_id": string,"position": number,"run_id": string,"status": string,"worker_id": string
                  }
                  Update: {
                    "account_name"?: string | null,"amount_kobo"?: number,"bank_account_last4"?: string | null,"bank_code"?: string | null,"bank_code_from_name"?: boolean,"bank_detail_change_id"?: string | null,"bank_name"?: string | null,"batch_id"?: string,"created_at"?: string,"currency"?: string,"id"?: string,"left_out_reason"?: string | null,"organisation_id"?: string,"payslip_id"?: string,"position"?: number,"run_id"?: string,"status"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payout_items_batch_fkey"
      columns: ["organisation_id","batch_id"]
isOneToOne: false
      referencedRelation: "payout_batches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payout_items_payslip_fkey"
      columns: ["organisation_id","payslip_id"]
isOneToOne: false
      referencedRelation: "payslips"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_items_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_items_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payout_supplement_items": {
                  Row: {
                    "account_name": string,"amount_kobo": number,"bank_account_last4": string,"bank_code": string,"bank_code_from_name": boolean,"bank_detail_change_id": string | null,"bank_name": string,"created_at": string,"currency": string,"id": string,"organisation_id": string,"original_item_id": string,"payslip_id": string,"position": number,"run_id": string,"status": string,"supplement_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_name": string,"amount_kobo": number,"bank_account_last4": string,"bank_code": string,"bank_code_from_name"?: boolean,"bank_detail_change_id"?: string | null,"bank_name": string,"created_at"?: string,"currency"?: string,"id"?: string,"organisation_id": string,"original_item_id": string,"payslip_id": string,"position": number,"run_id": string,"status"?: string,"supplement_id": string,"worker_id": string
                  }
                  Update: {
                    "account_name"?: string,"amount_kobo"?: number,"bank_account_last4"?: string,"bank_code"?: string,"bank_code_from_name"?: boolean,"bank_detail_change_id"?: string | null,"bank_name"?: string,"created_at"?: string,"currency"?: string,"id"?: string,"organisation_id"?: string,"original_item_id"?: string,"payslip_id"?: string,"position"?: number,"run_id"?: string,"status"?: string,"supplement_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payout_supplement_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payout_supplement_items_original_fkey"
      columns: ["organisation_id","original_item_id"]
isOneToOne: false
      referencedRelation: "payout_items"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_supplement_items_payslip_fkey"
      columns: ["organisation_id","payslip_id"]
isOneToOne: false
      referencedRelation: "payslips"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_supplement_items_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_supplement_items_supplement_fkey"
      columns: ["organisation_id","supplement_id"]
isOneToOne: false
      referencedRelation: "payout_supplements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payout_supplement_items_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payout_supplements": {
                  Row: {
                    "bank_format": string,"confirmed_at": string | null,"confirmed_by": string | null,"created_at": string,"currency": string,"file_bytes": number,"file_path": string,"file_sha256": string,"id": string,"item_count": number,"made_by": string,"organisation_id": string,"run_id": string,"status": string,"total_kobo": number,"void_reason": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "bank_format": string,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"created_at"?: string,"currency"?: string,"file_bytes": number,"file_path": string,"file_sha256": string,"id"?: string,"item_count": number,"made_by": string,"organisation_id": string,"run_id": string,"status"?: string,"total_kobo": number,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "bank_format"?: string,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"created_at"?: string,"currency"?: string,"file_bytes"?: number,"file_path"?: string,"file_sha256"?: string,"id"?: string,"item_count"?: number,"made_by"?: string,"organisation_id"?: string,"run_id"?: string,"status"?: string,"total_kobo"?: number,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "payout_supplements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payout_supplements_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_adjustments": {
                  Row: {
                    "amount_kobo": number,"corrects_payslip_id": string | null,"created_at": string,"created_by": string,"currency": string,"deduction_basis": string | null,"final_pay_item_id": string | null,"id": string,"instalment_count": number,"instalment_number": number,"kind": string,"label": string,"organisation_id": string,"pensionable": boolean,"reason": string,"regular": boolean,"run_id": string,"series_id": string,"set_off_agreement_id": string | null,"set_off_instalments": number | null,"set_off_series_id": string | null,"taxable": boolean,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"corrects_payslip_id"?: string | null,"created_at"?: string,"created_by": string,"currency"?: string,"deduction_basis"?: string | null,"final_pay_item_id"?: string | null,"id"?: string,"instalment_count"?: number,"instalment_number"?: number,"kind": string,"label": string,"organisation_id": string,"pensionable"?: boolean,"reason": string,"regular"?: boolean,"run_id": string,"series_id": string,"set_off_agreement_id"?: string | null,"set_off_instalments"?: number | null,"set_off_series_id"?: string | null,"taxable"?: boolean,"worker_id": string
                  }
                  Update: {
                    "amount_kobo"?: number,"corrects_payslip_id"?: string | null,"created_at"?: string,"created_by"?: string,"currency"?: string,"deduction_basis"?: string | null,"final_pay_item_id"?: string | null,"id"?: string,"instalment_count"?: number,"instalment_number"?: number,"kind"?: string,"label"?: string,"organisation_id"?: string,"pensionable"?: boolean,"reason"?: string,"regular"?: boolean,"run_id"?: string,"series_id"?: string,"set_off_agreement_id"?: string | null,"set_off_instalments"?: number | null,"set_off_series_id"?: string | null,"taxable"?: boolean,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_adjustments_corrects_fkey"
      columns: ["organisation_id","corrects_payslip_id"]
isOneToOne: false
      referencedRelation: "payslips"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_adjustments_final_pay_item_fkey"
      columns: ["organisation_id","final_pay_item_id"]
isOneToOne: false
      referencedRelation: "payroll_final_pay_items"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_adjustments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_adjustments_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_adjustments_set_off_agreement_fkey"
      columns: ["organisation_id","set_off_agreement_id"]
isOneToOne: false
      referencedRelation: "worker_set_off_agreements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_adjustments_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_annual_working_days": {
                  Row: {
                    "created_at": string,"created_by": string,"days": number,"effective_from": string,"id": string,"organisation_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"days": number,"effective_from": string,"id"?: string,"organisation_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"days"?: number,"effective_from"?: string,"id"?: string,"organisation_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_annual_working_days_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"payroll_anomalies": {
                  Row: {
                    "acknowledged_at": string | null,"acknowledged_by": string | null,"code": string,"created_at": string,"detail": NonNullable<Json>,"id": string,"organisation_id": string,"run_id": string,"severity": string,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "acknowledged_at"?: string | null,"acknowledged_by"?: string | null,"code": string,"created_at"?: string,"detail"?: NonNullable<Json>,"id"?: string,"organisation_id": string,"run_id": string,"severity": string,"worker_id"?: string | null
                  }
                  Update: {
                    "acknowledged_at"?: string | null,"acknowledged_by"?: string | null,"code"?: string,"created_at"?: string,"detail"?: NonNullable<Json>,"id"?: string,"organisation_id"?: string,"run_id"?: string,"severity"?: string,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_anomalies_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_anomalies_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_anomalies_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_approval_checks": {
                  Row: {
                    "actor_id": string,"created_at": string,"id": string,"inputs_sha256": string,"matches": boolean,"organisation_id": string,"read_started_at": string,"run_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id": string,"created_at"?: string,"id"?: string,"inputs_sha256": string,"matches": boolean,"organisation_id": string,"read_started_at": string,"run_id": string
                  }
                  Update: {
                    "actor_id"?: string,"created_at"?: string,"id"?: string,"inputs_sha256"?: string,"matches"?: boolean,"organisation_id"?: string,"read_started_at"?: string,"run_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_approval_checks_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_approval_checks_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_final_pay_items": {
                  Row: {
                    "amount_kobo": number,"annual_working_days": number | null,"basic_monthly_kobo": number | null,"change_reason": string | null,"computed_kobo": number | null,"created_at": string,"created_by": string,"currency": string,"days": number | null,"divisor_days": number | null,"exempt_cap_kobo": number | null,"exempt_kobo": number,"exempt_used_kobo": number | null,"further_reason": string | null,"id": string,"item_type": string,"organisation_id": string,"part_of_settlement": boolean,"prefill_days": number | null,"reason": string,"run_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"annual_working_days"?: number | null,"basic_monthly_kobo"?: number | null,"change_reason"?: string | null,"computed_kobo"?: number | null,"created_at"?: string,"created_by": string,"currency"?: string,"days"?: number | null,"divisor_days"?: number | null,"exempt_cap_kobo"?: number | null,"exempt_kobo"?: number,"exempt_used_kobo"?: number | null,"further_reason"?: string | null,"id"?: string,"item_type": string,"organisation_id": string,"part_of_settlement"?: boolean,"prefill_days"?: number | null,"reason": string,"run_id": string,"worker_id": string
                  }
                  Update: {
                    "amount_kobo"?: number,"annual_working_days"?: number | null,"basic_monthly_kobo"?: number | null,"change_reason"?: string | null,"computed_kobo"?: number | null,"created_at"?: string,"created_by"?: string,"currency"?: string,"days"?: number | null,"divisor_days"?: number | null,"exempt_cap_kobo"?: number | null,"exempt_kobo"?: number,"exempt_used_kobo"?: number | null,"further_reason"?: string | null,"id"?: string,"item_type"?: string,"organisation_id"?: string,"part_of_settlement"?: boolean,"prefill_days"?: number | null,"reason"?: string,"run_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_final_pay_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_final_pay_items_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_final_pay_items_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_holiday_pay_rates": {
                  Row: {
                    "created_at": string,"created_by": string,"effective_from": string,"id": string,"multiplier_bps": number,"organisation_id": string,"reason": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"effective_from": string,"id"?: string,"multiplier_bps": number,"organisation_id": string,"reason": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"effective_from"?: string,"id"?: string,"multiplier_bps"?: number,"organisation_id"?: string,"reason"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_holiday_pay_rates_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"payroll_itf_turnover": {
                  Row: {
                    "created_at": string,"created_by": string,"effective_from": string,"id": string,"organisation_id": string,"over_50m": boolean,"reason": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"effective_from": string,"id"?: string,"organisation_id": string,"over_50m": boolean,"reason": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"effective_from"?: string,"id"?: string,"organisation_id"?: string,"over_50m"?: boolean,"reason"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_itf_turnover_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"payroll_nhf_numbers": {
                  Row: {
                    "created_at": string,"created_by": string,"id": string,"nhf_number_enc": string | null,"nhf_number_last4": string | null,"organisation_id": string,"reason": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"id"?: string,"nhf_number_enc"?: string | null,"nhf_number_last4"?: string | null,"organisation_id": string,"reason": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"id"?: string,"nhf_number_enc"?: string | null,"nhf_number_last4"?: string | null,"organisation_id"?: string,"reason"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_nhf_numbers_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_nhf_numbers_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_opening_balances": {
                  Row: {
                    "as_of_month": string,"created_at": string,"created_by": string,"currency": string,"id": string,"organisation_id": string,"reason": string,"supersedes_id": string | null,"tax_year": number,"worker_id": string,"ytd_chargeable_kobo": number,"ytd_gross_kobo": number,"ytd_paye_kobo": number,"ytd_pension_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "as_of_month": string,"created_at"?: string,"created_by": string,"currency"?: string,"id"?: string,"organisation_id": string,"reason": string,"supersedes_id"?: string | null,"tax_year": number,"worker_id": string,"ytd_chargeable_kobo": number,"ytd_gross_kobo": number,"ytd_paye_kobo": number,"ytd_pension_kobo": number
                  }
                  Update: {
                    "as_of_month"?: string,"created_at"?: string,"created_by"?: string,"currency"?: string,"id"?: string,"organisation_id"?: string,"reason"?: string,"supersedes_id"?: string | null,"tax_year"?: number,"worker_id"?: string,"ytd_chargeable_kobo"?: number,"ytd_gross_kobo"?: number,"ytd_paye_kobo"?: number,"ytd_pension_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_opening_balances_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_opening_balances_supersedes_fkey"
      columns: ["organisation_id","supersedes_id"]
isOneToOne: false
      referencedRelation: "payroll_opening_balances"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_opening_balances_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_relief_declarations": {
                  Row: {
                    "annual_amount_kobo": number,"created_at": string,"created_by": string,"currency": string,"id": string,"kind": string,"organisation_id": string,"reason": string,"supersedes_id": string | null,"tax_year": number,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "annual_amount_kobo": number,"created_at"?: string,"created_by": string,"currency"?: string,"id"?: string,"kind": string,"organisation_id": string,"reason": string,"supersedes_id"?: string | null,"tax_year": number,"worker_id": string
                  }
                  Update: {
                    "annual_amount_kobo"?: number,"created_at"?: string,"created_by"?: string,"currency"?: string,"id"?: string,"kind"?: string,"organisation_id"?: string,"reason"?: string,"supersedes_id"?: string | null,"tax_year"?: number,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_relief_declarations_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_relief_declarations_supersedes_fkey"
      columns: ["organisation_id","supersedes_id"]
isOneToOne: false
      referencedRelation: "payroll_relief_declarations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_relief_declarations_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_relief_proofs": {
                  Row: {
                    "checked_by": string,"created_at": string,"declaration_id": string,"document_kind": string,"file_ext": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "checked_by": string,"created_at"?: string,"declaration_id": string,"document_kind": string,"file_ext": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"worker_id": string
                  }
                  Update: {
                    "checked_by"?: string,"created_at"?: string,"declaration_id"?: string,"document_kind"?: string,"file_ext"?: string,"id"?: string,"mime_type"?: string,"organisation_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_relief_proofs_declaration_fkey"
      columns: ["organisation_id","declaration_id"]
isOneToOne: false
      referencedRelation: "payroll_relief_declarations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_relief_proofs_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_relief_proofs_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_relief_verifications": {
                  Row: {
                    "created_at": string,"created_by": string,"decision": string,"declaration_id": string,"id": string,"note": string | null,"organisation_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"decision": string,"declaration_id": string,"id"?: string,"note"?: string | null,"organisation_id": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"decision"?: string,"declaration_id"?: string,"id"?: string,"note"?: string | null,"organisation_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_relief_verifications_declaration_fkey"
      columns: ["organisation_id","declaration_id"]
isOneToOne: false
      referencedRelation: "payroll_relief_declarations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_relief_verifications_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_relief_verifications_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_rotation_clause": {
                  Row: {
                    "confirmed": boolean,"created_at": string,"created_by": string,"effective_from": string,"id": string,"organisation_id": string,"statement": string
                  }
                  ComputedFields: never
                  Insert: {
                    "confirmed": boolean,"created_at"?: string,"created_by": string,"effective_from": string,"id"?: string,"organisation_id": string,"statement": string
                  }
                  Update: {
                    "confirmed"?: boolean,"created_at"?: string,"created_by"?: string,"effective_from"?: string,"id"?: string,"organisation_id"?: string,"statement"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_rotation_clause_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"payroll_run_decisions": {
                  Row: {
                    "actor_id": string,"created_at": string,"decision": string,"gross_kobo": number,"id": string,"inputs_sha256": string | null,"net_kobo": number,"organisation_id": string,"own_pay_acknowledged": boolean,"reason": string | null,"run_id": string,"uploaded_on": string | null,"worker_count": number
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id": string,"created_at"?: string,"decision": string,"gross_kobo": number,"id"?: string,"inputs_sha256"?: string | null,"net_kobo": number,"organisation_id": string,"own_pay_acknowledged"?: boolean,"reason"?: string | null,"run_id": string,"uploaded_on"?: string | null,"worker_count": number
                  }
                  Update: {
                    "actor_id"?: string,"created_at"?: string,"decision"?: string,"gross_kobo"?: number,"id"?: string,"inputs_sha256"?: string | null,"net_kobo"?: number,"organisation_id"?: string,"own_pay_acknowledged"?: boolean,"reason"?: string | null,"run_id"?: string,"uploaded_on"?: string | null,"worker_count"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_run_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_run_decisions_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_run_workers": {
                  Row: {
                    "created_at": string,"created_by": string,"id": string,"organisation_id": string,"run_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"id"?: string,"organisation_id": string,"run_id": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"id"?: string,"organisation_id"?: string,"run_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_run_workers_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_run_workers_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_run_workers_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payroll_runs": {
                  Row: {
                    "approved_at": string | null,"approved_by": string | null,"calculated_at": string | null,"calculated_by": string | null,"carried_forward_kobo": number,"created_at": string,"currency": string,"discard_reason": string | null,"discarded_at": string | null,"discarded_by": string | null,"employer_cost_kobo": number,"expenses_kobo": number,"gross_kobo": number,"id": string,"inputs_sha256": string | null,"itf_applies": boolean,"itf_kobo": number,"kind": string,"left_out": Json | null,"needs_recalculation": boolean,"net_kobo": number,"nhf_kobo": number,"nothing_due": (string)[],"nsitf_kobo": number,"off_cycle_note": string | null,"off_cycle_reason": string | null,"organisation_id": string,"other_deductions_kobo": number,"pay_date": string,"paye_kobo": number,"pension_employee_kobo": number,"pension_employer_kobo": number,"period_end": string,"period_start": string,"prepared_by": string,"released_at": string | null,"released_by": string | null,"reverses_run_id": string | null,"rule_set_id": string,"status": string,"submitted_at": string | null,"submitted_by": string | null,"updated_at": string,"worker_count": number
                  }
                  ComputedFields: never
                  Insert: {
                    "approved_at"?: string | null,"approved_by"?: string | null,"calculated_at"?: string | null,"calculated_by"?: string | null,"carried_forward_kobo"?: number,"created_at"?: string,"currency"?: string,"discard_reason"?: string | null,"discarded_at"?: string | null,"discarded_by"?: string | null,"employer_cost_kobo"?: number,"expenses_kobo"?: number,"gross_kobo"?: number,"id"?: string,"inputs_sha256"?: string | null,"itf_applies"?: boolean,"itf_kobo"?: number,"kind"?: string,"left_out"?: Json | null,"needs_recalculation"?: boolean,"net_kobo"?: number,"nhf_kobo"?: number,"nothing_due"?: (string)[],"nsitf_kobo"?: number,"off_cycle_note"?: string | null,"off_cycle_reason"?: string | null,"organisation_id": string,"other_deductions_kobo"?: number,"pay_date": string,"paye_kobo"?: number,"pension_employee_kobo"?: number,"pension_employer_kobo"?: number,"period_end": string,"period_start": string,"prepared_by": string,"released_at"?: string | null,"released_by"?: string | null,"reverses_run_id"?: string | null,"rule_set_id": string,"status"?: string,"submitted_at"?: string | null,"submitted_by"?: string | null,"updated_at"?: string,"worker_count"?: number
                  }
                  Update: {
                    "approved_at"?: string | null,"approved_by"?: string | null,"calculated_at"?: string | null,"calculated_by"?: string | null,"carried_forward_kobo"?: number,"created_at"?: string,"currency"?: string,"discard_reason"?: string | null,"discarded_at"?: string | null,"discarded_by"?: string | null,"employer_cost_kobo"?: number,"expenses_kobo"?: number,"gross_kobo"?: number,"id"?: string,"inputs_sha256"?: string | null,"itf_applies"?: boolean,"itf_kobo"?: number,"kind"?: string,"left_out"?: Json | null,"needs_recalculation"?: boolean,"net_kobo"?: number,"nhf_kobo"?: number,"nothing_due"?: (string)[],"nsitf_kobo"?: number,"off_cycle_note"?: string | null,"off_cycle_reason"?: string | null,"organisation_id"?: string,"other_deductions_kobo"?: number,"pay_date"?: string,"paye_kobo"?: number,"pension_employee_kobo"?: number,"pension_employer_kobo"?: number,"period_end"?: string,"period_start"?: string,"prepared_by"?: string,"released_at"?: string | null,"released_by"?: string | null,"reverses_run_id"?: string | null,"rule_set_id"?: string,"status"?: string,"submitted_at"?: string | null,"submitted_by"?: string | null,"updated_at"?: string,"worker_count"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "payroll_runs_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payroll_runs_reverses_fkey"
      columns: ["organisation_id","reverses_run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payroll_runs_reverses_run_id_fkey"
      columns: ["reverses_run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["id"]
    }
                  ]
                },"payslip_documents": {
                  Row: {
                    "id": string,"made_at": string,"made_by": string | null,"organisation_id": string,"payslip_id": string,"run_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"made_at"?: string,"made_by"?: string | null,"organisation_id": string,"payslip_id": string,"run_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  Update: {
                    "id"?: string,"made_at"?: string,"made_by"?: string | null,"organisation_id"?: string,"payslip_id"?: string,"run_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payslip_documents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payslip_documents_payslip_fkey"
      columns: ["organisation_id","payslip_id"]
isOneToOne: false
      referencedRelation: "payslips"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payslip_documents_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payslip_lines": {
                  Row: {
                    "amount_kobo": number,"code": string,"copies_line_id": string | null,"currency": string,"id": string,"kind": string,"label": string,"organisation_id": string,"payslip_id": string,"pensionable": boolean,"position": number,"regular": boolean | null,"run_id": string,"sign": number,"taxable": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"code": string,"copies_line_id"?: string | null,"currency"?: string,"id"?: string,"kind": string,"label": string,"organisation_id": string,"payslip_id": string,"pensionable": boolean,"position": number,"regular"?: boolean | null,"run_id": string,"sign"?: number,"taxable": boolean
                  }
                  Update: {
                    "amount_kobo"?: number,"code"?: string,"copies_line_id"?: string | null,"currency"?: string,"id"?: string,"kind"?: string,"label"?: string,"organisation_id"?: string,"payslip_id"?: string,"pensionable"?: boolean,"position"?: number,"regular"?: boolean | null,"run_id"?: string,"sign"?: number,"taxable"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "payslip_lines_copies_fkey"
      columns: ["organisation_id","copies_line_id"]
isOneToOne: false
      referencedRelation: "payslip_lines"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payslip_lines_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payslip_lines_payslip_fkey"
      columns: ["organisation_id","payslip_id"]
isOneToOne: false
      referencedRelation: "payslips"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payslip_snapshots": {
                  Row: {
                    "bank_account_last4": string | null,"bank_name": string | null,"currency": string,"organisation_id": string,"payslip_id": string,"rsa_pin_last4": string | null,"run_id": string,"taken_at": string,"ytd_gross_kobo": number,"ytd_net_kobo": number,"ytd_nhf_kobo": number,"ytd_paye_kobo": number,"ytd_payslips": number,"ytd_pension_employee_kobo": number,"ytd_year": number
                  }
                  ComputedFields: never
                  Insert: {
                    "bank_account_last4"?: string | null,"bank_name"?: string | null,"currency"?: string,"organisation_id": string,"payslip_id": string,"rsa_pin_last4"?: string | null,"run_id": string,"taken_at"?: string,"ytd_gross_kobo": number,"ytd_net_kobo": number,"ytd_nhf_kobo": number,"ytd_paye_kobo": number,"ytd_payslips": number,"ytd_pension_employee_kobo": number,"ytd_year": number
                  }
                  Update: {
                    "bank_account_last4"?: string | null,"bank_name"?: string | null,"currency"?: string,"organisation_id"?: string,"payslip_id"?: string,"rsa_pin_last4"?: string | null,"run_id"?: string,"taken_at"?: string,"ytd_gross_kobo"?: number,"ytd_net_kobo"?: number,"ytd_nhf_kobo"?: number,"ytd_paye_kobo"?: number,"ytd_payslips"?: number,"ytd_pension_employee_kobo"?: number,"ytd_year"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "payslip_snapshots_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payslip_snapshots_payslip_fkey"
      columns: ["organisation_id","payslip_id"]
isOneToOne: false
      referencedRelation: "payslips"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payslip_snapshots_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payslip_sources": {
                  Row: {
                    "created_at": string,"from_date": string,"id": string,"line_positions": (number)[],"off_day": boolean,"organisation_id": string,"payslip_id": string,"run_id": string,"source_id": string,"source_kind": string,"stands": boolean,"to_date": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"from_date": string,"id"?: string,"line_positions": (number)[],"off_day"?: boolean,"organisation_id": string,"payslip_id": string,"run_id": string,"source_id": string,"source_kind": string,"stands"?: boolean,"to_date": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"from_date"?: string,"id"?: string,"line_positions"?: (number)[],"off_day"?: boolean,"organisation_id"?: string,"payslip_id"?: string,"run_id"?: string,"source_id"?: string,"source_kind"?: string,"stands"?: boolean,"to_date"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payslip_sources_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payslip_sources_payslip_fkey"
      columns: ["organisation_id","payslip_id"]
isOneToOne: false
      referencedRelation: "payslips"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"payslips": {
                  Row: {
                    "carried_forward_kobo": number,"created_at": string,"currency": string,"cycle_days": number,"employed_rostered_days": number,"employer_cost_kobo": number,"employment_type": string,"expenses_kobo": number,"gross_kobo": number,"id": string,"itf_kobo": number,"leave_deducted_days": number,"net_kobo": number,"nhf_kobo": number,"nsitf_kobo": number,"organisation_id": string,"other_deductions_kobo": number,"pay_rate_ids": (string)[],"paye_kobo": number,"pension_employee_kobo": number,"pension_employer_kobo": number,"pfa_name": string | null,"reverses_payslip_id": string | null,"rostered_days": number,"rsa_pin_enc": string | null,"rsa_pin_snapshot": boolean,"rule_set_id": string,"run_id": string,"sign": number,"tax_state": string | null,"trace": NonNullable<Json>,"trace_version": number,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "carried_forward_kobo": number,"created_at"?: string,"currency"?: string,"cycle_days": number,"employed_rostered_days": number,"employer_cost_kobo": number,"employment_type": string,"expenses_kobo"?: number,"gross_kobo": number,"id"?: string,"itf_kobo": number,"leave_deducted_days": number,"net_kobo": number,"nhf_kobo": number,"nsitf_kobo": number,"organisation_id": string,"other_deductions_kobo": number,"pay_rate_ids"?: (string)[],"paye_kobo": number,"pension_employee_kobo": number,"pension_employer_kobo": number,"pfa_name"?: string | null,"reverses_payslip_id"?: string | null,"rostered_days": number,"rsa_pin_enc"?: string | null,"rsa_pin_snapshot"?: boolean,"rule_set_id": string,"run_id": string,"sign"?: number,"tax_state"?: string | null,"trace": NonNullable<Json>,"trace_version": number,"worker_id": string
                  }
                  Update: {
                    "carried_forward_kobo"?: number,"created_at"?: string,"currency"?: string,"cycle_days"?: number,"employed_rostered_days"?: number,"employer_cost_kobo"?: number,"employment_type"?: string,"expenses_kobo"?: number,"gross_kobo"?: number,"id"?: string,"itf_kobo"?: number,"leave_deducted_days"?: number,"net_kobo"?: number,"nhf_kobo"?: number,"nsitf_kobo"?: number,"organisation_id"?: string,"other_deductions_kobo"?: number,"pay_rate_ids"?: (string)[],"paye_kobo"?: number,"pension_employee_kobo"?: number,"pension_employer_kobo"?: number,"pfa_name"?: string | null,"reverses_payslip_id"?: string | null,"rostered_days"?: number,"rsa_pin_enc"?: string | null,"rsa_pin_snapshot"?: boolean,"rule_set_id"?: string,"run_id"?: string,"sign"?: number,"tax_state"?: string | null,"trace"?: NonNullable<Json>,"trace_version"?: number,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payslips_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "payslips_reverses_fkey"
      columns: ["organisation_id","reverses_payslip_id"]
isOneToOne: false
      referencedRelation: "payslips"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payslips_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payslips_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"pension_file_layouts": {
                  Row: {
                    "columns": (string)[],"id": string,"organisation_id": string,"pfa_key": string,"pfa_name": string,"totals_row": boolean,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "columns": (string)[],"id"?: string,"organisation_id": string,"pfa_key": string,"pfa_name": string,"totals_row": boolean,"updated_at"?: string
                  }
                  Update: {
                    "columns"?: (string)[],"id"?: string,"organisation_id"?: string,"pfa_key"?: string,"pfa_name"?: string,"totals_row"?: boolean,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pension_file_layouts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"people_groups": {
                  Row: {
                    "categories": (Database["public"]['Enums']["worker_category"])[],"created_at": string,"created_by": string | null,"department_ids": (string)[],"id": string,"job_titles": (string)[],"name": string,"organisation_id": string,"site_ids": (string)[],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "categories"?: (Database["public"]['Enums']["worker_category"])[],"created_at"?: string,"created_by"?: string | null,"department_ids"?: (string)[],"id"?: string,"job_titles"?: (string)[],"name": string,"organisation_id": string,"site_ids"?: (string)[],"updated_at"?: string
                  }
                  Update: {
                    "categories"?: (Database["public"]['Enums']["worker_category"])[],"created_at"?: string,"created_by"?: string | null,"department_ids"?: (string)[],"id"?: string,"job_titles"?: (string)[],"name"?: string,"organisation_id"?: string,"site_ids"?: (string)[],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "people_groups_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"person_field_values": {
                  Row: {
                    "created_at": string,"created_by": string,"field_id": string,"id": string,"organisation_id": string,"seq": number,"value": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"field_id": string,"id"?: string,"organisation_id": string,"seq"?: never,"value"?: string | null,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"field_id"?: string,"id"?: string,"organisation_id"?: string,"seq"?: never,"value"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "person_field_values_field_fkey"
      columns: ["organisation_id","field_id"]
isOneToOne: false
      referencedRelation: "person_fields"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "person_field_values_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "person_field_values_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"person_fields": {
                  Row: {
                    "archived_at": string | null,"choices": (string)[] | null,"created_at": string,"created_by": string,"id": string,"is_filter": boolean,"kind": string,"name": string,"organisation_id": string,"position": number,"updated_at": string,"visibility": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"choices"?: (string)[] | null,"created_at"?: string,"created_by": string,"id"?: string,"is_filter"?: boolean,"kind": string,"name": string,"organisation_id": string,"position"?: number,"updated_at"?: string,"visibility": string
                  }
                  Update: {
                    "archived_at"?: string | null,"choices"?: (string)[] | null,"created_at"?: string,"created_by"?: string,"id"?: string,"is_filter"?: boolean,"kind"?: string,"name"?: string,"organisation_id"?: string,"position"?: number,"updated_at"?: string,"visibility"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "person_fields_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"policy_sends": {
                  Row: {
                    "audience": string,"categories": (Database["public"]['Enums']["worker_category"])[],"department_ids": (string)[],"due_days": number | null,"id": string,"new_joiners": boolean,"office_ids": (string)[],"organisation_id": string,"people": number,"private": boolean,"sent_at": string,"sent_by": string,"signer_name": string,"signer_role": string,"stopped_at": string | null,"stopped_by": string | null,"template_id": string,"template_version_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "audience": string,"categories"?: (Database["public"]['Enums']["worker_category"])[],"department_ids"?: (string)[],"due_days"?: number | null,"id"?: string,"new_joiners"?: boolean,"office_ids"?: (string)[],"organisation_id": string,"people": number,"private": boolean,"sent_at"?: string,"sent_by": string,"signer_name": string,"signer_role": string,"stopped_at"?: string | null,"stopped_by"?: string | null,"template_id": string,"template_version_id": string
                  }
                  Update: {
                    "audience"?: string,"categories"?: (Database["public"]['Enums']["worker_category"])[],"department_ids"?: (string)[],"due_days"?: number | null,"id"?: string,"new_joiners"?: boolean,"office_ids"?: (string)[],"organisation_id"?: string,"people"?: number,"private"?: boolean,"sent_at"?: string,"sent_by"?: string,"signer_name"?: string,"signer_role"?: string,"stopped_at"?: string | null,"stopped_by"?: string | null,"template_id"?: string,"template_version_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "policy_sends_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "policy_sends_template_fkey"
      columns: ["organisation_id","template_id"]
isOneToOne: false
      referencedRelation: "letter_templates"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "policy_sends_version_fkey"
      columns: ["organisation_id","template_version_id"]
isOneToOne: false
      referencedRelation: "letter_template_versions"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"posts": {
                  Row: {
                    "band": string,"closed_on": string | null,"closed_reason": string | null,"contract_id": string | null,"created_at": string,"created_by": string | null,"headcount_requirement_id": string | null,"id": string,"kind": string | null,"name": string,"opened_on": string,"organisation_id": string,"role": string,"site_id": string,"status": string,"unit": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "band"?: string,"closed_on"?: string | null,"closed_reason"?: string | null,"contract_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"headcount_requirement_id"?: string | null,"id"?: string,"kind"?: never,"name": string,"opened_on": string,"organisation_id": string,"role": string,"site_id": string,"status"?: string,"unit": string,"updated_at"?: string
                  }
                  Update: {
                    "band"?: string,"closed_on"?: string | null,"closed_reason"?: string | null,"contract_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"headcount_requirement_id"?: string | null,"id"?: string,"kind"?: never,"name"?: string,"opened_on"?: string,"organisation_id"?: string,"role"?: string,"site_id"?: string,"status"?: string,"unit"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "posts_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "posts_contract_site_fkey"
      columns: ["organisation_id","contract_id","site_id"]
isOneToOne: false
      referencedRelation: "contract_sites"
      referencedColumns: ["organisation_id","contract_id","site_id"]
    },{
      foreignKeyName: "posts_headcount_fkey"
      columns: ["organisation_id","headcount_requirement_id"]
isOneToOne: false
      referencedRelation: "headcount_requirements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "posts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"probation_decisions": {
                  Row: {
                    "created_at": string,"decided_by": string | null,"decided_on": string,"decision": string,"extended_to": string | null,"id": string,"note": string | null,"organisation_id": string,"probation_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"decided_by"?: string | null,"decided_on": string,"decision": string,"extended_to"?: string | null,"id"?: string,"note"?: string | null,"organisation_id": string,"probation_id": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"decided_by"?: string | null,"decided_on"?: string,"decision"?: string,"extended_to"?: string | null,"id"?: string,"note"?: string | null,"organisation_id"?: string,"probation_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "probation_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "probation_decisions_probation_fkey"
      columns: ["organisation_id","probation_id"]
isOneToOne: false
      referencedRelation: "worker_probations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "probation_decisions_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"probation_policies": {
                  Row: {
                    "created_at": string,"created_by": string | null,"effective_from": string,"effective_to": string | null,"extension_allowed": boolean,"id": string,"months": number | null,"organisation_id": string,"preset": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"effective_from": string,"effective_to"?: string | null,"extension_allowed"?: boolean,"id"?: string,"months"?: number | null,"organisation_id": string,"preset": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"effective_from"?: string,"effective_to"?: string | null,"extension_allowed"?: boolean,"id"?: string,"months"?: number | null,"organisation_id"?: string,"preset"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "probation_policies_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"profile_photo_notices": {
                  Row: {
                    "id": string,"notice_version": string,"organisation_id": string,"read_at": string,"user_id": string,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"notice_version": string,"organisation_id": string,"read_at"?: string,"user_id": string,"worker_id"?: string | null
                  }
                  Update: {
                    "id"?: string,"notice_version"?: string,"organisation_id"?: string,"read_at"?: string,"user_id"?: string,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "profile_photo_notices_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profile_photo_notices_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"profile_photos": {
                  Row: {
                    "created_at": string,"ended_at": string | null,"ended_by": string | null,"ended_reason": string | null,"file_deleted_at": string | null,"file_ext": string,"hidden_since": string | null,"id": string,"notice_version": string,"organisation_id": string,"shown_at": string | null,"size_bytes": number | null,"status": string,"storage_path": string,"user_id": string,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"ended_at"?: string | null,"ended_by"?: string | null,"ended_reason"?: string | null,"file_deleted_at"?: string | null,"file_ext": string,"hidden_since"?: string | null,"id"?: string,"notice_version": string,"organisation_id": string,"shown_at"?: string | null,"size_bytes"?: number | null,"status"?: string,"storage_path": string,"user_id": string,"worker_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"ended_at"?: string | null,"ended_by"?: string | null,"ended_reason"?: string | null,"file_deleted_at"?: string | null,"file_ext"?: string,"hidden_since"?: string | null,"id"?: string,"notice_version"?: string,"organisation_id"?: string,"shown_at"?: string | null,"size_bytes"?: number | null,"status"?: string,"storage_path"?: string,"user_id"?: string,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "profile_photos_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profile_photos_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"profiles": {
                  Row: {
                    "created_at": string,"full_name": string | null,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"full_name"?: string | null,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"full_name"?: string | null,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    
                  ]
                },"project_budget_line_decisions": {
                  Row: {
                    "basis": string,"budget_line_id": string,"decided_at": string,"decided_by": string | null,"decided_by_membership_id": string | null,"decision": string,"id": string,"organisation_id": string,"project_id": string,"reason": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "basis"?: string,"budget_line_id": string,"decided_at"?: string,"decided_by"?: string | null,"decided_by_membership_id"?: string | null,"decision": string,"id"?: string,"organisation_id": string,"project_id": string,"reason"?: string | null
                  }
                  Update: {
                    "basis"?: string,"budget_line_id"?: string,"decided_at"?: string,"decided_by"?: string | null,"decided_by_membership_id"?: string | null,"decision"?: string,"id"?: string,"organisation_id"?: string,"project_id"?: string,"reason"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_budget_line_decisions_line_fkey"
      columns: ["organisation_id","project_id","budget_line_id"]
isOneToOne: false
      referencedRelation: "project_budget_lines"
      referencedColumns: ["organisation_id","project_id","id"]
    },{
      foreignKeyName: "project_budget_line_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_budget_line_decisions_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_budget_lines": {
                  Row: {
                    "amount_kobo": number,"category": string,"cost_category_id": string | null,"created_at": string,"created_by": string,"created_by_membership_id": string | null,"currency": string,"description": string,"id": string,"line_id": string,"organisation_id": string,"phase_id": string | null,"project_id": string,"reason": string | null,"removed": boolean,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"category": string,"cost_category_id"?: string | null,"created_at"?: string,"created_by": string,"created_by_membership_id"?: string | null,"currency"?: string,"description": string,"id"?: string,"line_id": string,"organisation_id": string,"phase_id"?: string | null,"project_id": string,"reason"?: string | null,"removed"?: boolean,"version": number
                  }
                  Update: {
                    "amount_kobo"?: number,"category"?: string,"cost_category_id"?: string | null,"created_at"?: string,"created_by"?: string,"created_by_membership_id"?: string | null,"currency"?: string,"description"?: string,"id"?: string,"line_id"?: string,"organisation_id"?: string,"phase_id"?: string | null,"project_id"?: string,"reason"?: string | null,"removed"?: boolean,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_budget_lines_cost_category_fkey"
      columns: ["organisation_id","cost_category_id"]
isOneToOne: false
      referencedRelation: "cost_categories"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "project_budget_lines_line_fkey"
      columns: ["organisation_id","project_id","line_id"]
isOneToOne: false
      referencedRelation: "project_budget_lines"
      referencedColumns: ["organisation_id","project_id","id"]
    },{
      foreignKeyName: "project_budget_lines_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_budget_lines_phase_fkey"
      columns: ["project_id","phase_id"]
isOneToOne: false
      referencedRelation: "project_phases"
      referencedColumns: ["project_id","id"]
    },{
      foreignKeyName: "project_budget_lines_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_kpi_measurements": {
                  Row: {
                    "amber_milli": number | null,"corrects_id": string | null,"direction": string,"id": string,"kpi_id": string,"measured_on": string,"note": string | null,"organisation_id": string,"project_id": string,"recorded_at": string,"recorded_by": string,"recorded_by_membership_id": string | null,"status": string,"target_milli": number,"value_milli": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amber_milli"?: number | null,"corrects_id"?: string | null,"direction": string,"id"?: string,"kpi_id": string,"measured_on": string,"note"?: string | null,"organisation_id": string,"project_id": string,"recorded_at"?: string,"recorded_by": string,"recorded_by_membership_id"?: string | null,"status": string,"target_milli": number,"value_milli": number
                  }
                  Update: {
                    "amber_milli"?: number | null,"corrects_id"?: string | null,"direction"?: string,"id"?: string,"kpi_id"?: string,"measured_on"?: string,"note"?: string | null,"organisation_id"?: string,"project_id"?: string,"recorded_at"?: string,"recorded_by"?: string,"recorded_by_membership_id"?: string | null,"status"?: string,"target_milli"?: number,"value_milli"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_kpi_measurements_corrects_fkey"
      columns: ["organisation_id","corrects_id","kpi_id"]
isOneToOne: false
      referencedRelation: "project_kpi_measurements"
      referencedColumns: ["organisation_id","id","kpi_id"]
    },{
      foreignKeyName: "project_kpi_measurements_kpi_fkey"
      columns: ["organisation_id","kpi_id","project_id"]
isOneToOne: false
      referencedRelation: "project_kpis"
      referencedColumns: ["organisation_id","id","project_id"]
    },{
      foreignKeyName: "project_kpi_measurements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"project_kpis": {
                  Row: {
                    "amber_milli": number | null,"created_at": string,"created_by": string,"created_by_membership_id": string | null,"direction": string,"id": string,"name": string,"organisation_id": string,"project_id": string,"retired_at": string | null,"retired_by": string | null,"target_milli": number,"unit": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amber_milli"?: number | null,"created_at"?: string,"created_by": string,"created_by_membership_id"?: string | null,"direction": string,"id"?: string,"name": string,"organisation_id": string,"project_id": string,"retired_at"?: string | null,"retired_by"?: string | null,"target_milli": number,"unit": string,"updated_at"?: string
                  }
                  Update: {
                    "amber_milli"?: number | null,"created_at"?: string,"created_by"?: string,"created_by_membership_id"?: string | null,"direction"?: string,"id"?: string,"name"?: string,"organisation_id"?: string,"project_id"?: string,"retired_at"?: string | null,"retired_by"?: string | null,"target_milli"?: number,"unit"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_kpis_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_kpis_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_members": {
                  Row: {
                    "added_at": string,"added_by": string | null,"id": string,"membership_id": string,"organisation_id": string,"project_id": string,"removed_at": string | null,"removed_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "added_at"?: string,"added_by"?: string | null,"id"?: string,"membership_id": string,"organisation_id": string,"project_id": string,"removed_at"?: string | null,"removed_by"?: string | null
                  }
                  Update: {
                    "added_at"?: string,"added_by"?: string | null,"id"?: string,"membership_id"?: string,"organisation_id"?: string,"project_id"?: string,"removed_at"?: string | null,"removed_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_members_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_members_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_milestone_billing_stops": {
                  Row: {
                    "decided_at": string,"decided_by": string,"decided_by_membership_id": string | null,"id": string,"organisation_id": string,"project_id": string,"reason": string,"review_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "decided_at"?: string,"decided_by": string,"decided_by_membership_id"?: string | null,"id"?: string,"organisation_id": string,"project_id": string,"reason": string,"review_id": string
                  }
                  Update: {
                    "decided_at"?: string,"decided_by"?: string,"decided_by_membership_id"?: string | null,"id"?: string,"organisation_id"?: string,"project_id"?: string,"reason"?: string,"review_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_milestone_billing_stops_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_milestone_billing_stops_review_fkey"
      columns: ["organisation_id","review_id","project_id"]
isOneToOne: false
      referencedRelation: "project_phase_reviews"
      referencedColumns: ["organisation_id","id","project_id"]
    }
                  ]
                },"project_milestones": {
                  Row: {
                    "amount_kobo": number,"contract_id": string,"created_at": string,"created_by": string,"created_by_membership_id": string | null,"currency": string,"id": string,"organisation_id": string,"phase_id": string,"project_id": string,"reason": string | null,"removed": boolean,"service_type": string,"version": number,"wht_rate_bps": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"contract_id": string,"created_at"?: string,"created_by": string,"created_by_membership_id"?: string | null,"currency"?: string,"id"?: string,"organisation_id": string,"phase_id": string,"project_id": string,"reason"?: string | null,"removed"?: boolean,"service_type": string,"version": number,"wht_rate_bps": number
                  }
                  Update: {
                    "amount_kobo"?: number,"contract_id"?: string,"created_at"?: string,"created_by"?: string,"created_by_membership_id"?: string | null,"currency"?: string,"id"?: string,"organisation_id"?: string,"phase_id"?: string,"project_id"?: string,"reason"?: string | null,"removed"?: boolean,"service_type"?: string,"version"?: number,"wht_rate_bps"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_milestones_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "project_milestones_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_milestones_phase_fkey"
      columns: ["project_id","phase_id"]
isOneToOne: false
      referencedRelation: "project_phases"
      referencedColumns: ["project_id","id"]
    },{
      foreignKeyName: "project_milestones_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_phase_review_decisions": {
                  Row: {
                    "bill_description": string | null,"bill_site_id": string | null,"decided_at": string,"decided_by": string | null,"decided_by_membership_id": string | null,"decided_on": string,"decision": string,"id": string,"link_id": string | null,"organisation_id": string,"project_id": string,"reason": string | null,"review_id": string,"route": string
                  }
                  ComputedFields: never
                  Insert: {
                    "bill_description"?: string | null,"bill_site_id"?: string | null,"decided_at"?: string,"decided_by"?: string | null,"decided_by_membership_id"?: string | null,"decided_on": string,"decision": string,"id"?: string,"link_id"?: string | null,"organisation_id": string,"project_id": string,"reason"?: string | null,"review_id": string,"route": string
                  }
                  Update: {
                    "bill_description"?: string | null,"bill_site_id"?: string | null,"decided_at"?: string,"decided_by"?: string | null,"decided_by_membership_id"?: string | null,"decided_on"?: string,"decision"?: string,"id"?: string,"link_id"?: string | null,"organisation_id"?: string,"project_id"?: string,"reason"?: string | null,"review_id"?: string,"route"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_phase_review_decisions_bill_site_fkey"
      columns: ["organisation_id","bill_site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "project_phase_review_decisions_link_fkey"
      columns: ["organisation_id","link_id"]
isOneToOne: false
      referencedRelation: "project_review_links"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "project_phase_review_decisions_link_review_fkey"
      columns: ["organisation_id","link_id","review_id"]
isOneToOne: false
      referencedRelation: "project_review_links"
      referencedColumns: ["organisation_id","id","review_id"]
    },{
      foreignKeyName: "project_phase_review_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_phase_review_decisions_review_fkey"
      columns: ["organisation_id","review_id","project_id"]
isOneToOne: false
      referencedRelation: "project_phase_reviews"
      referencedColumns: ["organisation_id","id","project_id"]
    }
                  ]
                },"project_phase_reviews": {
                  Row: {
                    "id": string,"manager_at_request": string | null,"milestone_id": string | null,"note": string,"organisation_id": string,"phase_id": string,"project_id": string,"requested_at": string,"requested_by": string,"requested_by_membership_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"manager_at_request"?: string | null,"milestone_id"?: string | null,"note": string,"organisation_id": string,"phase_id": string,"project_id": string,"requested_at"?: string,"requested_by": string,"requested_by_membership_id"?: string | null
                  }
                  Update: {
                    "id"?: string,"manager_at_request"?: string | null,"milestone_id"?: string | null,"note"?: string,"organisation_id"?: string,"phase_id"?: string,"project_id"?: string,"requested_at"?: string,"requested_by"?: string,"requested_by_membership_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_phase_reviews_milestone_fkey"
      columns: ["organisation_id","phase_id","milestone_id"]
isOneToOne: false
      referencedRelation: "project_milestones"
      referencedColumns: ["organisation_id","phase_id","id"]
    },{
      foreignKeyName: "project_phase_reviews_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_phase_reviews_phase_fkey"
      columns: ["project_id","phase_id"]
isOneToOne: false
      referencedRelation: "project_phases"
      referencedColumns: ["project_id","id"]
    },{
      foreignKeyName: "project_phase_reviews_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_phases": {
                  Row: {
                    "created_at": string,"created_by": string | null,"end_date": string | null,"id": string,"name": string,"organisation_id": string,"position": number,"project_id": string,"start_date": string | null,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"end_date"?: string | null,"id"?: string,"name": string,"organisation_id": string,"position": number,"project_id": string,"start_date"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"end_date"?: string | null,"id"?: string,"name"?: string,"organisation_id"?: string,"position"?: number,"project_id"?: string,"start_date"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_phases_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_phases_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_review_links": {
                  Row: {
                    "created_at": string,"created_by": string,"created_by_membership_id": string | null,"expires_at": string,"id": string,"organisation_id": string,"project_id": string,"review_id": string,"token_hash": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"created_by_membership_id"?: string | null,"expires_at": string,"id": string,"organisation_id": string,"project_id": string,"review_id": string,"token_hash": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"created_by_membership_id"?: string | null,"expires_at"?: string,"id"?: string,"organisation_id"?: string,"project_id"?: string,"review_id"?: string,"token_hash"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_review_links_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_review_links_review_fkey"
      columns: ["organisation_id","review_id","project_id"]
isOneToOne: false
      referencedRelation: "project_phase_reviews"
      referencedColumns: ["organisation_id","id","project_id"]
    }
                  ]
                },"project_risk_updates": {
                  Row: {
                    "created_at": string,"created_by": string,"created_by_membership_id": string | null,"id": string,"impact": string | null,"kind": string,"likelihood": string | null,"mitigation": string | null,"organisation_id": string,"owner_membership_id": string | null,"project_id": string,"reason": string | null,"risk_id": string,"seq": number,"severity": string | null,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"created_by_membership_id"?: string | null,"id"?: string,"impact"?: string | null,"kind": string,"likelihood"?: string | null,"mitigation"?: string | null,"organisation_id": string,"owner_membership_id"?: string | null,"project_id": string,"reason"?: string | null,"risk_id": string,"seq": number,"severity"?: string | null,"status": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"created_by_membership_id"?: string | null,"id"?: string,"impact"?: string | null,"kind"?: string,"likelihood"?: string | null,"mitigation"?: string | null,"organisation_id"?: string,"owner_membership_id"?: string | null,"project_id"?: string,"reason"?: string | null,"risk_id"?: string,"seq"?: number,"severity"?: string | null,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_risk_updates_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_risk_updates_risk_fkey"
      columns: ["organisation_id","risk_id","project_id","kind"]
isOneToOne: false
      referencedRelation: "project_risks"
      referencedColumns: ["organisation_id","id","project_id","kind"]
    }
                  ]
                },"project_risks": {
                  Row: {
                    "created_at": string,"created_by": string,"created_by_membership_id": string | null,"description": string | null,"id": string,"kind": string,"organisation_id": string,"project_id": string,"title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"created_by_membership_id"?: string | null,"description"?: string | null,"id"?: string,"kind": string,"organisation_id": string,"project_id": string,"title": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"created_by_membership_id"?: string | null,"description"?: string | null,"id"?: string,"kind"?: string,"organisation_id"?: string,"project_id"?: string,"title"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_risks_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_risks_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_scope_changes": {
                  Row: {
                    "acceptance_criteria": string | null,"base_version_id": string,"deliverables": string,"id": string,"impact": string,"in_scope": string | null,"manager_at_raise": string | null,"organisation_id": string,"out_of_scope": string | null,"project_id": string,"raised_at": string,"raised_by": string,"raised_by_membership_id": string | null,"reason": string,"summary": string
                  }
                  ComputedFields: never
                  Insert: {
                    "acceptance_criteria"?: string | null,"base_version_id": string,"deliverables": string,"id"?: string,"impact": string,"in_scope"?: string | null,"manager_at_raise"?: string | null,"organisation_id": string,"out_of_scope"?: string | null,"project_id": string,"raised_at"?: string,"raised_by": string,"raised_by_membership_id"?: string | null,"reason": string,"summary": string
                  }
                  Update: {
                    "acceptance_criteria"?: string | null,"base_version_id"?: string,"deliverables"?: string,"id"?: string,"impact"?: string,"in_scope"?: string | null,"manager_at_raise"?: string | null,"organisation_id"?: string,"out_of_scope"?: string | null,"project_id"?: string,"raised_at"?: string,"raised_by"?: string,"raised_by_membership_id"?: string | null,"reason"?: string,"summary"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_scope_changes_base_fkey"
      columns: ["organisation_id","base_version_id","project_id"]
isOneToOne: false
      referencedRelation: "project_scope_versions"
      referencedColumns: ["organisation_id","id","project_id"]
    },{
      foreignKeyName: "project_scope_changes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_scope_changes_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_scope_decisions": {
                  Row: {
                    "change_id": string,"decided_at": string,"decided_by": string,"decided_by_membership_id": string | null,"decision": string,"id": string,"organisation_id": string,"project_id": string,"reason": string | null,"version_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "change_id": string,"decided_at"?: string,"decided_by": string,"decided_by_membership_id"?: string | null,"decision": string,"id"?: string,"organisation_id": string,"project_id": string,"reason"?: string | null,"version_id"?: string | null
                  }
                  Update: {
                    "change_id"?: string,"decided_at"?: string,"decided_by"?: string,"decided_by_membership_id"?: string | null,"decision"?: string,"id"?: string,"organisation_id"?: string,"project_id"?: string,"reason"?: string | null,"version_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_scope_decisions_change_fkey"
      columns: ["organisation_id","change_id","project_id"]
isOneToOne: false
      referencedRelation: "project_scope_changes"
      referencedColumns: ["organisation_id","id","project_id"]
    },{
      foreignKeyName: "project_scope_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_scope_decisions_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "project_scope_decisions_version_fkey"
      columns: ["organisation_id","version_id","change_id"]
isOneToOne: false
      referencedRelation: "project_scope_versions"
      referencedColumns: ["organisation_id","id","change_id"]
    }
                  ]
                },"project_scope_versions": {
                  Row: {
                    "acceptance_criteria": string | null,"change_id": string | null,"created_at": string,"created_by": string,"created_by_membership_id": string | null,"deliverables": string,"id": string,"in_scope": string | null,"organisation_id": string,"out_of_scope": string | null,"project_id": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "acceptance_criteria"?: string | null,"change_id"?: string | null,"created_at"?: string,"created_by": string,"created_by_membership_id"?: string | null,"deliverables": string,"id"?: string,"in_scope"?: string | null,"organisation_id": string,"out_of_scope"?: string | null,"project_id": string,"version": number
                  }
                  Update: {
                    "acceptance_criteria"?: string | null,"change_id"?: string | null,"created_at"?: string,"created_by"?: string,"created_by_membership_id"?: string | null,"deliverables"?: string,"id"?: string,"in_scope"?: string | null,"organisation_id"?: string,"out_of_scope"?: string | null,"project_id"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_scope_versions_change_fkey"
      columns: ["organisation_id","change_id","project_id"]
isOneToOne: false
      referencedRelation: "project_scope_changes"
      referencedColumns: ["organisation_id","id","project_id"]
    },{
      foreignKeyName: "project_scope_versions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_scope_versions_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_task_checklist_items": {
                  Row: {
                    "created_at": string,"created_by": string | null,"done_at": string | null,"done_by": string | null,"id": string,"label": string,"organisation_id": string,"position": number,"project_id": string,"task_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"done_at"?: string | null,"done_by"?: string | null,"id"?: string,"label": string,"organisation_id": string,"position": number,"project_id": string,"task_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"done_at"?: string | null,"done_by"?: string | null,"id"?: string,"label"?: string,"organisation_id"?: string,"position"?: number,"project_id"?: string,"task_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_task_checklist_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_task_checklist_items_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "project_task_checklist_items_task_fkey"
      columns: ["project_id","task_id"]
isOneToOne: false
      referencedRelation: "project_tasks"
      referencedColumns: ["project_id","id"]
    }
                  ]
                },"project_task_dependencies": {
                  Row: {
                    "created_at": string,"created_by": string | null,"depends_on_task_id": string,"id": string,"organisation_id": string,"project_id": string,"task_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"depends_on_task_id": string,"id"?: string,"organisation_id": string,"project_id": string,"task_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"depends_on_task_id"?: string,"id"?: string,"organisation_id"?: string,"project_id"?: string,"task_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_task_dependencies_on_fkey"
      columns: ["project_id","depends_on_task_id"]
isOneToOne: false
      referencedRelation: "project_tasks"
      referencedColumns: ["project_id","id"]
    },{
      foreignKeyName: "project_task_dependencies_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_task_dependencies_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "project_task_dependencies_task_fkey"
      columns: ["project_id","task_id"]
isOneToOne: false
      referencedRelation: "project_tasks"
      referencedColumns: ["project_id","id"]
    }
                  ]
                },"project_task_reminders": {
                  Row: {
                    "assignee_membership_id": string | null,"assignee_worker_id": string | null,"created_at": string,"id": string,"organisation_id": string,"reminded_on": string,"task_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assignee_membership_id"?: string | null,"assignee_worker_id"?: string | null,"created_at"?: string,"id"?: string,"organisation_id": string,"reminded_on": string,"task_id": string
                  }
                  Update: {
                    "assignee_membership_id"?: string | null,"assignee_worker_id"?: string | null,"created_at"?: string,"id"?: string,"organisation_id"?: string,"reminded_on"?: string,"task_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_task_reminders_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_task_reminders_task_fkey"
      columns: ["organisation_id","task_id"]
isOneToOne: false
      referencedRelation: "project_tasks"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"project_tasks": {
                  Row: {
                    "assignee_membership_id": string | null,"assignee_worker_id": string | null,"created_at": string,"created_by": string | null,"done_at": string | null,"done_by": string | null,"due_date": string | null,"id": string,"notes": string | null,"organisation_id": string,"phase_id": string | null,"priority": string,"project_id": string,"start_date": string | null,"status": string,"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assignee_membership_id"?: string | null,"assignee_worker_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"done_at"?: string | null,"done_by"?: string | null,"due_date"?: string | null,"id"?: string,"notes"?: string | null,"organisation_id": string,"phase_id"?: string | null,"priority"?: string,"project_id": string,"start_date"?: string | null,"status"?: string,"title": string,"updated_at"?: string
                  }
                  Update: {
                    "assignee_membership_id"?: string | null,"assignee_worker_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"done_at"?: string | null,"done_by"?: string | null,"due_date"?: string | null,"id"?: string,"notes"?: string | null,"organisation_id"?: string,"phase_id"?: string | null,"priority"?: string,"project_id"?: string,"start_date"?: string | null,"status"?: string,"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "project_tasks_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "project_tasks_phase_fkey"
      columns: ["project_id","phase_id"]
isOneToOne: false
      referencedRelation: "project_phases"
      referencedColumns: ["project_id","id"]
    },{
      foreignKeyName: "project_tasks_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "project_tasks_worker_fkey"
      columns: ["organisation_id","assignee_worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"projects": {
                  Row: {
                    "client_id": string | null,"contract_id": string | null,"created_at": string,"created_by": string | null,"description": string | null,"id": string,"kind": string,"manager_membership_id": string | null,"name": string,"organisation_id": string,"project_type": string,"site_id": string | null,"start_date": string | null,"status": string,"target_date": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id"?: string | null,"contract_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"description"?: string | null,"id"?: string,"kind"?: string,"manager_membership_id"?: string | null,"name": string,"organisation_id": string,"project_type"?: string,"site_id"?: string | null,"start_date"?: string | null,"status"?: string,"target_date"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "client_id"?: string | null,"contract_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"description"?: string | null,"id"?: string,"kind"?: string,"manager_membership_id"?: string | null,"name"?: string,"organisation_id"?: string,"project_type"?: string,"site_id"?: string | null,"start_date"?: string | null,"status"?: string,"target_date"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "projects_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "projects_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "projects_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "projects_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"public_holidays": {
                  Row: {
                    "created_at": string,"created_by": string | null,"holiday_date": string,"id": string,"name": string,"organisation_id": string,"removed_at": string | null,"removed_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"holiday_date": string,"id"?: string,"name": string,"organisation_id": string,"removed_at"?: string | null,"removed_by"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"holiday_date"?: string,"id"?: string,"name"?: string,"organisation_id"?: string,"removed_at"?: string | null,"removed_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "public_holidays_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"punches": {
                  Row: {
                    "accuracy_m": number | null,"checkpoint_id": string | null,"client_event_id": string,"clock_drift_seconds": number,"created_at": string,"crew_batch_id": string | null,"device_time": string,"distance_m": number | null,"flags": (string)[],"geofence_result": string,"id": string,"kind": string,"location": unknown,"organisation_id": string,"outside_note": string | null,"outside_reason": string | null,"payload_hash": string,"received_at": string,"recorded_at": string,"recorded_by_user": string,"selfie_deleted_at": string | null,"selfie_expected": boolean,"selfie_path": string | null,"selfie_uploaded_at": string | null,"shift_assignment_id": string | null,"shift_id": string | null,"site_id": string | null,"source": string,"time_source": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accuracy_m"?: number | null,"checkpoint_id"?: string | null,"client_event_id": string,"clock_drift_seconds": number,"created_at"?: string,"crew_batch_id"?: string | null,"device_time": string,"distance_m"?: number | null,"flags"?: (string)[],"geofence_result": string,"id"?: string,"kind": string,"location"?: unknown,"organisation_id": string,"outside_note"?: string | null,"outside_reason"?: string | null,"payload_hash": string,"received_at"?: string,"recorded_at": string,"recorded_by_user": string,"selfie_deleted_at"?: string | null,"selfie_expected"?: boolean,"selfie_path"?: string | null,"selfie_uploaded_at"?: string | null,"shift_assignment_id"?: string | null,"shift_id"?: string | null,"site_id"?: string | null,"source"?: string,"time_source": string,"worker_id": string
                  }
                  Update: {
                    "accuracy_m"?: number | null,"checkpoint_id"?: string | null,"client_event_id"?: string,"clock_drift_seconds"?: number,"created_at"?: string,"crew_batch_id"?: string | null,"device_time"?: string,"distance_m"?: number | null,"flags"?: (string)[],"geofence_result"?: string,"id"?: string,"kind"?: string,"location"?: unknown,"organisation_id"?: string,"outside_note"?: string | null,"outside_reason"?: string | null,"payload_hash"?: string,"received_at"?: string,"recorded_at"?: string,"recorded_by_user"?: string,"selfie_deleted_at"?: string | null,"selfie_expected"?: boolean,"selfie_path"?: string | null,"selfie_uploaded_at"?: string | null,"shift_assignment_id"?: string | null,"shift_id"?: string | null,"site_id"?: string | null,"source"?: string,"time_source"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "punches_assignment_fkey"
      columns: ["organisation_id","shift_assignment_id"]
isOneToOne: false
      referencedRelation: "shift_assignments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "punches_checkpoint_fkey"
      columns: ["organisation_id","checkpoint_id"]
isOneToOne: false
      referencedRelation: "site_checkpoints"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "punches_crew_batch_fkey"
      columns: ["organisation_id","crew_batch_id"]
isOneToOne: false
      referencedRelation: "crew_punch_batches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "punches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "punches_shift_fkey"
      columns: ["organisation_id","shift_id"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "punches_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "punches_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"purchase_quotes": {
                  Row: {
                    "confirmed_at": string | null,"created_at": string,"file_ext": string,"id": string,"organisation_id": string,"sha256": string | null,"size_bytes": number | null,"storage_path": string,"uploaded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "confirmed_at"?: string | null,"created_at"?: string,"file_ext": string,"id"?: string,"organisation_id": string,"sha256"?: string | null,"size_bytes"?: number | null,"storage_path": string,"uploaded_by": string
                  }
                  Update: {
                    "confirmed_at"?: string | null,"created_at"?: string,"file_ext"?: string,"id"?: string,"organisation_id"?: string,"sha256"?: string | null,"size_bytes"?: number | null,"storage_path"?: string,"uploaded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "purchase_quotes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"purchase_request_decisions": {
                  Row: {
                    "created_at": string,"decided_by": string,"decision": string,"id": string,"no_second_approver": boolean,"organisation_id": string,"reason": string | null,"request_id": string,"step": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"decided_by": string,"decision": string,"id"?: string,"no_second_approver"?: boolean,"organisation_id": string,"reason"?: string | null,"request_id": string,"step": string,"version": number
                  }
                  Update: {
                    "created_at"?: string,"decided_by"?: string,"decision"?: string,"id"?: string,"no_second_approver"?: boolean,"organisation_id"?: string,"reason"?: string | null,"request_id"?: string,"step"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "purchase_request_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_request_decisions_request_fkey"
      columns: ["organisation_id","request_id"]
isOneToOne: false
      referencedRelation: "purchase_requests"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "purchase_request_decisions_version_fkey"
      columns: ["request_id","version"]
isOneToOne: false
      referencedRelation: "purchase_request_versions"
      referencedColumns: ["request_id","version"]
    }
                  ]
                },"purchase_request_versions": {
                  Row: {
                    "amount_kobo": number,"by_owner": boolean,"created_at": string,"created_by": string,"currency": string,"id": string,"needed_by": string,"organisation_id": string,"quote_id": string | null,"reason": string,"request_id": string,"title": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"by_owner": boolean,"created_at"?: string,"created_by": string,"currency"?: string,"id"?: string,"needed_by": string,"organisation_id": string,"quote_id"?: string | null,"reason": string,"request_id": string,"title": string,"version": number
                  }
                  Update: {
                    "amount_kobo"?: number,"by_owner"?: boolean,"created_at"?: string,"created_by"?: string,"currency"?: string,"id"?: string,"needed_by"?: string,"organisation_id"?: string,"quote_id"?: string | null,"reason"?: string,"request_id"?: string,"title"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "purchase_request_versions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "purchase_request_versions_quote_fkey"
      columns: ["organisation_id","quote_id"]
isOneToOne: false
      referencedRelation: "purchase_quotes"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "purchase_request_versions_request_fkey"
      columns: ["organisation_id","request_id"]
isOneToOne: false
      referencedRelation: "purchase_requests"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"purchase_requests": {
                  Row: {
                    "created_at": string,"id": string,"organisation_id": string,"requested_by": string,"status": string,"updated_at": string,"version": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"organisation_id": string,"requested_by": string,"status"?: string,"updated_at"?: string,"version"?: number
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"organisation_id"?: string,"requested_by"?: string,"status"?: string,"updated_at"?: string,"version"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "purchase_requests_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"rate_card_lines": {
                  Row: {
                    "band": string,"created_at": string,"created_by": string | null,"currency": string,"id": string,"organisation_id": string,"ot_multiplier_bps": number | null,"ot_rate_kobo": number | null,"rate_card_id": string,"rate_kobo": number,"role": string,"service_type": string,"sort_order": number,"unit": string,"wht_rate_bps": number
                  }
                  ComputedFields: never
                  Insert: {
                    "band"?: string,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"id"?: string,"organisation_id": string,"ot_multiplier_bps"?: number | null,"ot_rate_kobo"?: number | null,"rate_card_id": string,"rate_kobo": number,"role": string,"service_type"?: string,"sort_order"?: number,"unit": string,"wht_rate_bps": number
                  }
                  Update: {
                    "band"?: string,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"id"?: string,"organisation_id"?: string,"ot_multiplier_bps"?: number | null,"ot_rate_kobo"?: number | null,"rate_card_id"?: string,"rate_kobo"?: number,"role"?: string,"service_type"?: string,"sort_order"?: number,"unit"?: string,"wht_rate_bps"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "rate_card_lines_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rate_card_lines_rate_card_fkey"
      columns: ["organisation_id","rate_card_id"]
isOneToOne: false
      referencedRelation: "rate_cards"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"rate_cards": {
                  Row: {
                    "contract_id": string,"created_at": string,"created_by": string | null,"effective_from": string,"effective_to": string | null,"id": string,"note": string | null,"organisation_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "contract_id": string,"created_at"?: string,"created_by"?: string | null,"effective_from": string,"effective_to"?: string | null,"id"?: string,"note"?: string | null,"organisation_id": string,"updated_at"?: string
                  }
                  Update: {
                    "contract_id"?: string,"created_at"?: string,"created_by"?: string | null,"effective_from"?: string,"effective_to"?: string | null,"id"?: string,"note"?: string | null,"organisation_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rate_cards_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "rate_cards_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"receipt_cancellations": {
                  Row: {
                    "actor_id": string,"created_at": string,"id": string,"organisation_id": string,"reason": string,"receipt_id": string,"reversal_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id": string,"created_at"?: string,"id"?: string,"organisation_id": string,"reason": string,"receipt_id": string,"reversal_id"?: string | null
                  }
                  Update: {
                    "actor_id"?: string,"created_at"?: string,"id"?: string,"organisation_id"?: string,"reason"?: string,"receipt_id"?: string,"reversal_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "receipt_cancellations_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "receipt_cancellations_receipt_fkey"
      columns: ["organisation_id","receipt_id"]
isOneToOne: false
      referencedRelation: "receipts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "receipt_cancellations_reversal_fkey"
      columns: ["organisation_id","reversal_id"]
isOneToOne: false
      referencedRelation: "payment_allocations"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"receipt_documents": {
                  Row: {
                    "id": string,"made_at": string,"made_by": string | null,"organisation_id": string,"receipt_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"made_at"?: string,"made_by"?: string | null,"organisation_id": string,"receipt_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  Update: {
                    "id"?: string,"made_at"?: string,"made_by"?: string | null,"organisation_id"?: string,"receipt_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "receipt_documents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "receipt_documents_receipt_fkey"
      columns: ["organisation_id","receipt_id"]
isOneToOne: false
      referencedRelation: "receipts"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"receipt_lines": {
                  Row: {
                    "amount_kobo": number,"client_id": string,"currency": string,"id": string,"invoice_id": string,"invoice_number": string,"organisation_id": string,"outstanding_after_kobo": number,"position": number,"receipt_id": string,"vat_withheld_kobo": number,"wht_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"client_id": string,"currency"?: string,"id"?: string,"invoice_id": string,"invoice_number": string,"organisation_id": string,"outstanding_after_kobo": number,"position": number,"receipt_id": string,"vat_withheld_kobo"?: number,"wht_kobo"?: number
                  }
                  Update: {
                    "amount_kobo"?: number,"client_id"?: string,"currency"?: string,"id"?: string,"invoice_id"?: string,"invoice_number"?: string,"organisation_id"?: string,"outstanding_after_kobo"?: number,"position"?: number,"receipt_id"?: string,"vat_withheld_kobo"?: number,"wht_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "receipt_lines_invoice_fkey"
      columns: ["organisation_id","invoice_id","client_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "receipt_lines_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "receipt_lines_receipt_fkey"
      columns: ["organisation_id","receipt_id","client_id"]
isOneToOne: false
      referencedRelation: "receipts"
      referencedColumns: ["organisation_id","id","client_id"]
    }
                  ]
                },"receipts": {
                  Row: {
                    "account_last4": string | null,"allocated_kobo": number,"amount_kobo": number,"bank_name": string | null,"client_id": string,"client_legal_name": string,"credit_kept_kobo": number,"currency": string,"id": string,"issued_at": string,"issued_by": string | null,"method": string,"number": string,"number_value": number,"organisation_id": string,"payment_id": string,"replaces_receipt_id": string | null,"supplier_address": string | null,"supplier_legal_name": string,"supplier_rc_number": string | null,"supplier_tin": string | null,"supplier_trading_name": string | null,"value_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_last4"?: string | null,"allocated_kobo": number,"amount_kobo": number,"bank_name"?: string | null,"client_id": string,"client_legal_name": string,"credit_kept_kobo": number,"currency"?: string,"id"?: string,"issued_at"?: string,"issued_by"?: string | null,"method"?: string,"number": string,"number_value": number,"organisation_id": string,"payment_id": string,"replaces_receipt_id"?: string | null,"supplier_address"?: string | null,"supplier_legal_name": string,"supplier_rc_number"?: string | null,"supplier_tin"?: string | null,"supplier_trading_name"?: string | null,"value_date": string
                  }
                  Update: {
                    "account_last4"?: string | null,"allocated_kobo"?: number,"amount_kobo"?: number,"bank_name"?: string | null,"client_id"?: string,"client_legal_name"?: string,"credit_kept_kobo"?: number,"currency"?: string,"id"?: string,"issued_at"?: string,"issued_by"?: string | null,"method"?: string,"number"?: string,"number_value"?: number,"organisation_id"?: string,"payment_id"?: string,"replaces_receipt_id"?: string | null,"supplier_address"?: string | null,"supplier_legal_name"?: string,"supplier_rc_number"?: string | null,"supplier_tin"?: string | null,"supplier_trading_name"?: string | null,"value_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "receipts_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "receipts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "receipts_payment_fkey"
      columns: ["organisation_id","payment_id","client_id"]
isOneToOne: false
      referencedRelation: "payment_facts"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "receipts_payment_fkey"
      columns: ["organisation_id","payment_id","client_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "receipts_replaces_fkey"
      columns: ["organisation_id","replaces_receipt_id"]
isOneToOne: false
      referencedRelation: "receipts"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"reminder_pauses": {
                  Row: {
                    "action": string,"actor_id": string,"client_id": string,"created_at": string,"id": string,"invoice_id": string | null,"organisation_id": string,"reason": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id": string,"client_id": string,"created_at"?: string,"id"?: string,"invoice_id"?: string | null,"organisation_id": string,"reason"?: string | null
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string,"client_id"?: string,"created_at"?: string,"id"?: string,"invoice_id"?: string | null,"organisation_id"?: string,"reason"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "reminder_pauses_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "reminder_pauses_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "reminder_pauses_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"reminder_send_invoices": {
                  Row: {
                    "client_id": string,"created_at": string,"currency": string,"id": string,"invoice_id": string,"organisation_id": string,"outstanding_kobo": number,"send_id": string,"step_on": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id": string,"created_at"?: string,"currency"?: string,"id"?: string,"invoice_id": string,"organisation_id": string,"outstanding_kobo": number,"send_id": string,"step_on": string
                  }
                  Update: {
                    "client_id"?: string,"created_at"?: string,"currency"?: string,"id"?: string,"invoice_id"?: string,"organisation_id"?: string,"outstanding_kobo"?: number,"send_id"?: string,"step_on"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "reminder_send_invoices_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "reminder_send_invoices_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "reminder_send_invoices_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reminder_send_invoices_send_fkey"
      columns: ["organisation_id","send_id"]
isOneToOne: false
      referencedRelation: "invoice_sends"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"review_forms": {
                  Row: {
                    "archived": boolean,"created_at": string,"created_by": string,"id": string,"name": string,"organisation_id": string,"questions": NonNullable<Json>,"scale": (string)[],"scale_name": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived"?: boolean,"created_at"?: string,"created_by": string,"id"?: string,"name": string,"organisation_id": string,"questions": NonNullable<Json>,"scale"?: (string)[],"scale_name"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "archived"?: boolean,"created_at"?: string,"created_by"?: string,"id"?: string,"name"?: string,"organisation_id"?: string,"questions"?: NonNullable<Json>,"scale"?: (string)[],"scale_name"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "review_forms_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"review_notes": {
                  Row: {
                    "id": string,"kind": string,"note": string | null,"organisation_id": string,"reason": string,"review_id": string,"worker_id": string,"written_at": string,"written_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"kind": string,"note"?: string | null,"organisation_id": string,"reason": string,"review_id": string,"worker_id": string,"written_at"?: string,"written_by": string
                  }
                  Update: {
                    "id"?: string,"kind"?: string,"note"?: string | null,"organisation_id"?: string,"reason"?: string,"review_id"?: string,"worker_id"?: string,"written_at"?: string,"written_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "review_notes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "review_notes_review_fkey"
      columns: ["organisation_id","review_id","worker_id"]
isOneToOne: false
      referencedRelation: "reviews"
      referencedColumns: ["organisation_id","id","worker_id"]
    },{
      foreignKeyName: "review_notes_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"review_rounds": {
                  Row: {
                    "created_at": string,"created_by": string,"due_on": string,"form_id": string,"id": string,"name": string,"organisation_id": string,"questions": NonNullable<Json>,"scale": (string)[],"scale_name": string | null,"self_due_on": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"due_on": string,"form_id": string,"id"?: string,"name": string,"organisation_id": string,"questions": NonNullable<Json>,"scale"?: (string)[],"scale_name"?: string | null,"self_due_on": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"due_on"?: string,"form_id"?: string,"id"?: string,"name"?: string,"organisation_id"?: string,"questions"?: NonNullable<Json>,"scale"?: (string)[],"scale_name"?: string | null,"self_due_on"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "review_rounds_form_fkey"
      columns: ["organisation_id","form_id"]
isOneToOne: false
      referencedRelation: "review_forms"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "review_rounds_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"review_words": {
                  Row: {
                    "answers": NonNullable<Json>,"id": string,"kind": string,"organisation_id": string,"review_id": string,"saved_at": string,"saved_by": string,"summary": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "answers"?: NonNullable<Json>,"id"?: string,"kind": string,"organisation_id": string,"review_id": string,"saved_at"?: string,"saved_by": string,"summary"?: string | null,"worker_id": string
                  }
                  Update: {
                    "answers"?: NonNullable<Json>,"id"?: string,"kind"?: string,"organisation_id"?: string,"review_id"?: string,"saved_at"?: string,"saved_by"?: string,"summary"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "review_words_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "review_words_review_fkey"
      columns: ["organisation_id","review_id","worker_id"]
isOneToOne: false
      referencedRelation: "reviews"
      referencedColumns: ["organisation_id","id","worker_id"]
    },{
      foreignKeyName: "review_words_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"reviews": {
                  Row: {
                    "cancelled_at": string | null,"cancelled_by": string | null,"closed_without_signature": boolean,"created_at": string,"created_by": string,"id": string,"manager_saved_at": string | null,"manager_saved_by": string | null,"organisation_id": string,"round_id": string,"self_saved_at": string | null,"self_submitted_at": string | null,"shared_at": string | null,"shared_by": string | null,"signed_at": string | null,"signed_by": string | null,"status": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cancelled_at"?: string | null,"cancelled_by"?: string | null,"closed_without_signature"?: boolean,"created_at"?: string,"created_by": string,"id"?: string,"manager_saved_at"?: string | null,"manager_saved_by"?: string | null,"organisation_id": string,"round_id": string,"self_saved_at"?: string | null,"self_submitted_at"?: string | null,"shared_at"?: string | null,"shared_by"?: string | null,"signed_at"?: string | null,"signed_by"?: string | null,"status"?: string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "cancelled_at"?: string | null,"cancelled_by"?: string | null,"closed_without_signature"?: boolean,"created_at"?: string,"created_by"?: string,"id"?: string,"manager_saved_at"?: string | null,"manager_saved_by"?: string | null,"organisation_id"?: string,"round_id"?: string,"self_saved_at"?: string | null,"self_submitted_at"?: string | null,"shared_at"?: string | null,"shared_by"?: string | null,"signed_at"?: string | null,"signed_by"?: string | null,"status"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "reviews_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "reviews_round_fkey"
      columns: ["organisation_id","round_id"]
isOneToOne: false
      referencedRelation: "review_rounds"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "reviews_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"role_grant_notices": {
                  Row: {
                    "actor_id": string | null,"created_at": string,"id": string,"member_user_id": string,"needs_payroll_confirmation": boolean,"notified_at": string | null,"organisation_id": string,"pack": Database["public"]['Enums']["membership_role"],"sent_to": (string)[]
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"created_at"?: string,"id"?: string,"member_user_id": string,"needs_payroll_confirmation"?: boolean,"notified_at"?: string | null,"organisation_id": string,"pack": Database["public"]['Enums']["membership_role"],"sent_to"?: (string)[]
                  }
                  Update: {
                    "actor_id"?: string | null,"created_at"?: string,"id"?: string,"member_user_id"?: string,"needs_payroll_confirmation"?: boolean,"notified_at"?: string | null,"organisation_id"?: string,"pack"?: Database["public"]['Enums']["membership_role"],"sent_to"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "role_grant_notices_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"roster_publications": {
                  Row: {
                    "assigned_count": number,"id": string,"open_count": number,"organisation_id": string,"published_at": string,"published_by": string | null,"site_id": string,"snapshot": NonNullable<Json>,"version": number,"week_start": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_count"?: number,"id"?: string,"open_count"?: number,"organisation_id": string,"published_at"?: string,"published_by"?: string | null,"site_id": string,"snapshot"?: NonNullable<Json>,"version": number,"week_start": string
                  }
                  Update: {
                    "assigned_count"?: number,"id"?: string,"open_count"?: number,"organisation_id"?: string,"published_at"?: string,"published_by"?: string | null,"site_id"?: string,"snapshot"?: NonNullable<Json>,"version"?: number,"week_start"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "roster_publications_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "roster_publications_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"roster_requirements": {
                  Row: {
                    "contract_id": string | null,"created_at": string,"created_by": string | null,"days_of_week": (number)[],"duration_minutes": number | null,"effective_from": string,"effective_to": string | null,"end_time": string,"id": string,"organisation_id": string,"post_id": string,"required_count": number,"site_id": string,"start_time": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "contract_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"days_of_week": (number)[],"duration_minutes"?: never,"effective_from": string,"effective_to"?: string | null,"end_time": string,"id"?: string,"organisation_id": string,"post_id": string,"required_count": number,"site_id": string,"start_time": string,"updated_at"?: string
                  }
                  Update: {
                    "contract_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"days_of_week"?: (number)[],"duration_minutes"?: never,"effective_from"?: string,"effective_to"?: string | null,"end_time"?: string,"id"?: string,"organisation_id"?: string,"post_id"?: string,"required_count"?: number,"site_id"?: string,"start_time"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "roster_requirements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "roster_requirements_post_fkey"
      columns: ["organisation_id","post_id","contract_id","site_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id","contract_id","site_id"]
    },{
      foreignKeyName: "roster_requirements_post_site_fkey"
      columns: ["organisation_id","post_id","site_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id","site_id"]
    }
                  ]
                },"rota_pay_exceptions": {
                  Row: {
                    "created_at": string,"created_by": string,"id": string,"organisation_id": string,"period_start": string,"reason": string,"usual_days": boolean,"version": number,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"id"?: string,"organisation_id": string,"period_start": string,"reason": string,"usual_days": boolean,"version": number,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"id"?: string,"organisation_id"?: string,"period_start"?: string,"reason"?: string,"usual_days"?: boolean,"version"?: number,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rota_pay_exceptions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "rota_pay_exceptions_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"rotation_patterns": {
                  Row: {
                    "archived_at": string | null,"archived_by": string | null,"created_at": string,"created_by": string | null,"cycle": string,"cycle_days": number | null,"id": string,"name": string,"organisation_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "archived_at"?: string | null,"archived_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"cycle": string,"cycle_days"?: never,"id"?: string,"name": string,"organisation_id": string,"updated_at"?: string
                  }
                  Update: {
                    "archived_at"?: string | null,"archived_by"?: string | null,"created_at"?: string,"created_by"?: string | null,"cycle"?: string,"cycle_days"?: never,"id"?: string,"name"?: string,"organisation_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "rotation_patterns_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"saved_reports": {
                  Row: {
                    "add_up": boolean,"columns": (string)[],"created_at": string,"created_by": string | null,"filters": NonNullable<Json>,"id": string,"name": string,"organisation_id": string,"source": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "add_up"?: boolean,"columns": (string)[],"created_at"?: string,"created_by"?: string | null,"filters"?: NonNullable<Json>,"id"?: string,"name": string,"organisation_id": string,"source": string,"updated_at"?: string
                  }
                  Update: {
                    "add_up"?: boolean,"columns"?: (string)[],"created_at"?: string,"created_by"?: string | null,"filters"?: NonNullable<Json>,"id"?: string,"name"?: string,"organisation_id"?: string,"source"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "saved_reports_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"set_off_agreement_files": {
                  Row: {
                    "created_at": string,"file_ext": string,"file_name": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"file_ext": string,"file_name": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"file_ext"?: string,"file_name"?: string,"id"?: string,"mime_type"?: string,"organisation_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string,"uploaded_by"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "set_off_agreement_files_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "set_off_agreement_files_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"setup_checklist_dismissals": {
                  Row: {
                    "checklist_key": string,"dismissed_at": string,"id": string,"organisation_id": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "checklist_key"?: string,"dismissed_at"?: string,"id"?: string,"organisation_id": string,"user_id": string
                  }
                  Update: {
                    "checklist_key"?: string,"dismissed_at"?: string,"id"?: string,"organisation_id"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "setup_checklist_dismissals_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"shift_assignments": {
                  Row: {
                    "assigned_at": string,"assigned_by": string | null,"created_at": string,"ends_at": string,"id": string,"organisation_id": string,"removed_at": string | null,"removed_by": string | null,"removed_reason": string | null,"shift_date": string,"shift_id": string,"site_id": string,"starts_at": string,"status": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_at"?: string,"assigned_by"?: string | null,"created_at"?: string,"ends_at": string,"id"?: string,"organisation_id": string,"removed_at"?: string | null,"removed_by"?: string | null,"removed_reason"?: string | null,"shift_date": string,"shift_id": string,"site_id": string,"starts_at": string,"status"?: string,"worker_id": string
                  }
                  Update: {
                    "assigned_at"?: string,"assigned_by"?: string | null,"created_at"?: string,"ends_at"?: string,"id"?: string,"organisation_id"?: string,"removed_at"?: string | null,"removed_by"?: string | null,"removed_reason"?: string | null,"shift_date"?: string,"shift_id"?: string,"site_id"?: string,"starts_at"?: string,"status"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shift_assignments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shift_assignments_shift_fkey"
      columns: ["organisation_id","shift_id","site_id","shift_date"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["organisation_id","id","site_id","shift_date"]
    },{
      foreignKeyName: "shift_assignments_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"shift_claims": {
                  Row: {
                    "closed_at": string | null,"closed_by": string | null,"created_at": string,"id": string,"offer_id": string,"organisation_id": string,"reason": string | null,"status": string,"swap_assignment_id": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "closed_at"?: string | null,"closed_by"?: string | null,"created_at"?: string,"id"?: string,"offer_id": string,"organisation_id": string,"reason"?: string | null,"status": string,"swap_assignment_id"?: string | null,"worker_id": string
                  }
                  Update: {
                    "closed_at"?: string | null,"closed_by"?: string | null,"created_at"?: string,"id"?: string,"offer_id"?: string,"organisation_id"?: string,"reason"?: string | null,"status"?: string,"swap_assignment_id"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shift_claims_offer_fkey"
      columns: ["organisation_id","offer_id"]
isOneToOne: false
      referencedRelation: "shift_offers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "shift_claims_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shift_claims_swap_fkey"
      columns: ["organisation_id","swap_assignment_id"]
isOneToOne: false
      referencedRelation: "shift_assignments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "shift_claims_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"shift_offers": {
                  Row: {
                    "closed_at": string | null,"closed_by": string | null,"created_at": string,"created_by": string,"ends_at": string,"from_assignment_id": string | null,"from_worker_id": string | null,"id": string,"kind": string,"organisation_id": string,"post_id": string,"shift_date": string,"shift_id": string,"site_id": string,"starts_at": string,"status": string
                  }
                  ComputedFields: never
                  Insert: {
                    "closed_at"?: string | null,"closed_by"?: string | null,"created_at"?: string,"created_by": string,"ends_at": string,"from_assignment_id"?: string | null,"from_worker_id"?: string | null,"id"?: string,"kind": string,"organisation_id": string,"post_id": string,"shift_date": string,"shift_id": string,"site_id": string,"starts_at": string,"status"?: string
                  }
                  Update: {
                    "closed_at"?: string | null,"closed_by"?: string | null,"created_at"?: string,"created_by"?: string,"ends_at"?: string,"from_assignment_id"?: string | null,"from_worker_id"?: string | null,"id"?: string,"kind"?: string,"organisation_id"?: string,"post_id"?: string,"shift_date"?: string,"shift_id"?: string,"site_id"?: string,"starts_at"?: string,"status"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "shift_offers_assignment_fkey"
      columns: ["organisation_id","from_assignment_id"]
isOneToOne: false
      referencedRelation: "shift_assignments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "shift_offers_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shift_offers_shift_fkey"
      columns: ["organisation_id","shift_id","site_id","shift_date"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["organisation_id","id","site_id","shift_date"]
    },{
      foreignKeyName: "shift_offers_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "shift_offers_worker_fkey"
      columns: ["organisation_id","from_worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"shifts": {
                  Row: {
                    "contract_id": string | null,"created_at": string,"created_by": string | null,"ends_at": string,"id": string,"organisation_id": string,"post_id": string,"required_count": number,"requirement_id": string | null,"shift_date": string,"site_id": string,"starts_at": string,"status": string,"updated_at": string,"work_unit_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "contract_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"ends_at": string,"id"?: string,"organisation_id": string,"post_id": string,"required_count": number,"requirement_id"?: string | null,"shift_date": string,"site_id": string,"starts_at": string,"status"?: string,"updated_at"?: string,"work_unit_id"?: string | null
                  }
                  Update: {
                    "contract_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"ends_at"?: string,"id"?: string,"organisation_id"?: string,"post_id"?: string,"required_count"?: number,"requirement_id"?: string | null,"shift_date"?: string,"site_id"?: string,"starts_at"?: string,"status"?: string,"updated_at"?: string,"work_unit_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "shifts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "shifts_post_fkey"
      columns: ["organisation_id","post_id","contract_id","site_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id","contract_id","site_id"]
    },{
      foreignKeyName: "shifts_post_site_fkey"
      columns: ["organisation_id","post_id","site_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id","site_id"]
    },{
      foreignKeyName: "shifts_requirement_fkey"
      columns: ["organisation_id","requirement_id"]
isOneToOne: false
      referencedRelation: "roster_requirements"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"site_checkpoints": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"location": unknown,"name": string,"organisation_id": string,"qr_rotated_at": string | null,"qr_token": string,"retired_at": string | null,"retired_by": string | null,"site_id": string,"sort_order": number,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"location"?: unknown,"name": string,"organisation_id": string,"qr_rotated_at"?: string | null,"qr_token"?: string,"retired_at"?: string | null,"retired_by"?: string | null,"site_id": string,"sort_order"?: number,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"location"?: unknown,"name"?: string,"organisation_id"?: string,"qr_rotated_at"?: string | null,"qr_token"?: string,"retired_at"?: string | null,"retired_by"?: string | null,"site_id"?: string,"sort_order"?: number,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "site_checkpoints_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "site_checkpoints_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"sites": {
                  Row: {
                    "address": string | null,"boundary": unknown,"centre": unknown,"client_id": string | null,"created_at": string,"created_by": string | null,"geofence": unknown,"geofence_set_at": string | null,"geofence_set_by": string | null,"id": string,"is_placeholder": boolean,"kind": string,"landmark": string | null,"name": string,"organisation_id": string,"radius_m": number,"state": string | null,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: string | null,"boundary"?: unknown,"centre"?: unknown,"client_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"geofence"?: unknown,"geofence_set_at"?: string | null,"geofence_set_by"?: string | null,"id"?: string,"is_placeholder"?: boolean,"kind"?: string,"landmark"?: string | null,"name": string,"organisation_id": string,"radius_m"?: number,"state"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "address"?: string | null,"boundary"?: unknown,"centre"?: unknown,"client_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"geofence"?: unknown,"geofence_set_at"?: string | null,"geofence_set_by"?: string | null,"id"?: string,"is_placeholder"?: boolean,"kind"?: string,"landmark"?: string | null,"name"?: string,"organisation_id"?: string,"radius_m"?: number,"state"?: string | null,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "sites_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "sites_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"small_business_declarations": {
                  Row: {
                    "declared_at": string,"declared_by": string,"fixed_assets_within_limit": boolean,"id": string,"no_professional_services": boolean,"organisation_id": string,"seq": number,"turnover_within_limit": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "declared_at"?: string,"declared_by": string,"fixed_assets_within_limit": boolean,"id"?: string,"no_professional_services": boolean,"organisation_id": string,"seq"?: never,"turnover_within_limit": boolean
                  }
                  Update: {
                    "declared_at"?: string,"declared_by"?: string,"fixed_assets_within_limit"?: boolean,"id"?: string,"no_professional_services"?: boolean,"organisation_id"?: string,"seq"?: never,"turnover_within_limit"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "small_business_declarations_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"staff_id_corrections": {
                  Row: {
                    "approved_by": string | null,"cancelled_by": string | null,"created_at": string,"decided_at": string | null,"decision_note": string | null,"id": string,"new_staff_id": string,"old_staff_id": string,"organisation_id": string,"reason": string,"rejected_by": string | null,"requested_by": string,"status": Database["public"]['Enums']["staff_id_correction_status"],"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "approved_by"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"decided_at"?: string | null,"decision_note"?: string | null,"id"?: string,"new_staff_id": string,"old_staff_id": string,"organisation_id": string,"reason": string,"rejected_by"?: string | null,"requested_by"?: string,"status"?: Database["public"]['Enums']["staff_id_correction_status"],"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "approved_by"?: string | null,"cancelled_by"?: string | null,"created_at"?: string,"decided_at"?: string | null,"decision_note"?: string | null,"id"?: string,"new_staff_id"?: string,"old_staff_id"?: string,"organisation_id"?: string,"reason"?: string,"rejected_by"?: string | null,"requested_by"?: string,"status"?: Database["public"]['Enums']["staff_id_correction_status"],"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "staff_id_corrections_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "staff_id_corrections_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"staff_queries": {
                  Row: {
                    "body": string,"closed_at": string | null,"closed_by": string | null,"first_replied_at": string | null,"id": string,"kind": string,"organisation_id": string,"outcome_note": string | null,"raised_at": string,"raised_by": string,"raised_by_name": string,"reminded_at": string | null,"reply_by": string,"status": string,"subject": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"closed_at"?: string | null,"closed_by"?: string | null,"first_replied_at"?: string | null,"id"?: string,"kind": string,"organisation_id": string,"outcome_note"?: string | null,"raised_at"?: string,"raised_by": string,"raised_by_name": string,"reminded_at"?: string | null,"reply_by": string,"status"?: string,"subject": string,"worker_id": string
                  }
                  Update: {
                    "body"?: string,"closed_at"?: string | null,"closed_by"?: string | null,"first_replied_at"?: string | null,"id"?: string,"kind"?: string,"organisation_id"?: string,"outcome_note"?: string | null,"raised_at"?: string,"raised_by"?: string,"raised_by_name"?: string,"reminded_at"?: string | null,"reply_by"?: string,"status"?: string,"subject"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "staff_queries_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "staff_queries_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"staff_query_replies": {
                  Row: {
                    "author_name": string,"author_role": string,"author_user_id": string,"body": string,"created_at": string,"id": string,"organisation_id": string,"query_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "author_name": string,"author_role": string,"author_user_id": string,"body": string,"created_at"?: string,"id"?: string,"organisation_id": string,"query_id": string
                  }
                  Update: {
                    "author_name"?: string,"author_role"?: string,"author_user_id"?: string,"body"?: string,"created_at"?: string,"id"?: string,"organisation_id"?: string,"query_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "staff_query_replies_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "staff_query_replies_query_fkey"
      columns: ["organisation_id","query_id"]
isOneToOne: false
      referencedRelation: "staff_queries"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"stand_in_decisions": {
                  Row: {
                    "actor": string,"actor_name": string,"approved": boolean,"created_at": string,"decision_id": string | null,"id": string,"kind": string,"organisation_id": string,"principal_name": string,"principal_user_id": string,"stand_in_id": string,"subject_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor": string,"actor_name": string,"approved": boolean,"created_at"?: string,"decision_id"?: string | null,"id"?: string,"kind": string,"organisation_id": string,"principal_name": string,"principal_user_id": string,"stand_in_id": string,"subject_id": string
                  }
                  Update: {
                    "actor"?: string,"actor_name"?: string,"approved"?: boolean,"created_at"?: string,"decision_id"?: string | null,"id"?: string,"kind"?: string,"organisation_id"?: string,"principal_name"?: string,"principal_user_id"?: string,"stand_in_id"?: string,"subject_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "stand_in_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "stand_in_decisions_stand_in_id_fkey"
      columns: ["stand_in_id"]
isOneToOne: false
      referencedRelation: "stand_ins"
      referencedColumns: ["id"]
    }
                  ]
                },"stand_ins": {
                  Row: {
                    "created_at": string,"end_date": string,"end_reason": string | null,"ended_at": string | null,"ended_by": string | null,"id": string,"organisation_id": string,"principal_membership_id": string,"principal_name": string,"principal_user_id": string,"stand_in_membership_id": string,"stand_in_name": string,"stand_in_user_id": string,"start_date": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"end_date": string,"end_reason"?: string | null,"ended_at"?: string | null,"ended_by"?: string | null,"id"?: string,"organisation_id": string,"principal_membership_id": string,"principal_name": string,"principal_user_id": string,"stand_in_membership_id": string,"stand_in_name": string,"stand_in_user_id": string,"start_date": string
                  }
                  Update: {
                    "created_at"?: string,"end_date"?: string,"end_reason"?: string | null,"ended_at"?: string | null,"ended_by"?: string | null,"id"?: string,"organisation_id"?: string,"principal_membership_id"?: string,"principal_name"?: string,"principal_user_id"?: string,"stand_in_membership_id"?: string,"stand_in_name"?: string,"stand_in_user_id"?: string,"start_date"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "stand_ins_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"statement_formats": {
                  Row: {
                    "column_map": NonNullable<Json>,"created_at": string,"created_by": string,"id": string,"kind": string,"name": string,"organisation_bank_account_id": string,"organisation_id": string,"template_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "column_map": NonNullable<Json>,"created_at"?: string,"created_by": string,"id"?: string,"kind": string,"name": string,"organisation_bank_account_id": string,"organisation_id": string,"template_id"?: string | null
                  }
                  Update: {
                    "column_map"?: NonNullable<Json>,"created_at"?: string,"created_by"?: string,"id"?: string,"kind"?: string,"name"?: string,"organisation_bank_account_id"?: string,"organisation_id"?: string,"template_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "statement_formats_account_fkey"
      columns: ["organisation_id","organisation_bank_account_id"]
isOneToOne: false
      referencedRelation: "organisation_bank_accounts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "statement_formats_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"statutory_payment_resolutions": {
                  Row: {
                    "amount_kobo": number,"created_at": string,"currency": string,"id": string,"kind": string,"note": string | null,"organisation_id": string,"payment_id": string,"receipt_id": string | null,"received_on": string | null,"recorded_by": string,"reference": string | null,"remittance_id": string,"target_remittance_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"created_at"?: string,"currency"?: string,"id"?: string,"kind": string,"note"?: string | null,"organisation_id": string,"payment_id": string,"receipt_id"?: string | null,"received_on"?: string | null,"recorded_by": string,"reference"?: string | null,"remittance_id": string,"target_remittance_id"?: string | null
                  }
                  Update: {
                    "amount_kobo"?: number,"created_at"?: string,"currency"?: string,"id"?: string,"kind"?: string,"note"?: string | null,"organisation_id"?: string,"payment_id"?: string,"receipt_id"?: string | null,"received_on"?: string | null,"recorded_by"?: string,"reference"?: string | null,"remittance_id"?: string,"target_remittance_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "statutory_payment_resolutions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "statutory_payment_resolutions_payment_fkey"
      columns: ["organisation_id","payment_id"]
isOneToOne: false
      referencedRelation: "statutory_payments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "statutory_payment_resolutions_receipt_fkey"
      columns: ["organisation_id","receipt_id"]
isOneToOne: false
      referencedRelation: "statutory_receipts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "statutory_payment_resolutions_remittance_fkey"
      columns: ["organisation_id","remittance_id"]
isOneToOne: false
      referencedRelation: "statutory_remittances"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "statutory_payment_resolutions_target_fkey"
      columns: ["organisation_id","target_remittance_id"]
isOneToOne: false
      referencedRelation: "statutory_remittances"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"statutory_payments": {
                  Row: {
                    "created_at": string,"currency": string,"entry": string,"id": string,"organisation_id": string,"paid_amount_kobo": number | null,"paid_on": string | null,"reason": string | null,"receipt_id": string | null,"recorded_by": string,"reference": string | null,"remittance_id": string,"voids_payment_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"currency"?: string,"entry": string,"id"?: string,"organisation_id": string,"paid_amount_kobo"?: number | null,"paid_on"?: string | null,"reason"?: string | null,"receipt_id"?: string | null,"recorded_by": string,"reference"?: string | null,"remittance_id": string,"voids_payment_id"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"currency"?: string,"entry"?: string,"id"?: string,"organisation_id"?: string,"paid_amount_kobo"?: number | null,"paid_on"?: string | null,"reason"?: string | null,"receipt_id"?: string | null,"recorded_by"?: string,"reference"?: string | null,"remittance_id"?: string,"voids_payment_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "statutory_payments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "statutory_payments_receipt_fkey"
      columns: ["organisation_id","receipt_id"]
isOneToOne: false
      referencedRelation: "statutory_receipts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "statutory_payments_remittance_fkey"
      columns: ["organisation_id","remittance_id"]
isOneToOne: false
      referencedRelation: "statutory_remittances"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "statutory_payments_voids_fkey"
      columns: ["organisation_id","voids_payment_id"]
isOneToOne: false
      referencedRelation: "statutory_payments"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"statutory_receipts": {
                  Row: {
                    "checked_by": string,"created_at": string,"file_ext": string,"id": string,"mime_type": string,"organisation_id": string,"remittance_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  ComputedFields: never
                  Insert: {
                    "checked_by": string,"created_at"?: string,"file_ext": string,"id": string,"mime_type": string,"organisation_id": string,"remittance_id": string,"sha256": string,"size_bytes": number,"storage_path": string
                  }
                  Update: {
                    "checked_by"?: string,"created_at"?: string,"file_ext"?: string,"id"?: string,"mime_type"?: string,"organisation_id"?: string,"remittance_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "statutory_receipts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "statutory_receipts_remittance_fkey"
      columns: ["organisation_id","remittance_id"]
isOneToOne: false
      referencedRelation: "statutory_remittances"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"statutory_remittance_voids": {
                  Row: {
                    "created_at": string,"id": string,"organisation_id": string,"reason": string,"remittance_id": string,"run_id": string,"voided_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"organisation_id": string,"reason": string,"remittance_id": string,"run_id": string,"voided_by": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"organisation_id"?: string,"reason"?: string,"remittance_id"?: string,"run_id"?: string,"voided_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "statutory_remittance_voids_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "statutory_remittance_voids_remittance_fkey"
      columns: ["organisation_id","remittance_id"]
isOneToOne: false
      referencedRelation: "statutory_remittances"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "statutory_remittance_voids_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"statutory_remittances": {
                  Row: {
                    "amount_kobo": number,"authority_key": string | null,"authority_name": string | null,"authority_variants": (string)[],"created_at": string,"currency": string,"due_date": string | null,"id": string,"kind": string,"organisation_id": string,"run_id": string,"worker_count": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"authority_key"?: string | null,"authority_name"?: string | null,"authority_variants"?: (string)[],"created_at"?: string,"currency"?: string,"due_date"?: string | null,"id"?: string,"kind": string,"organisation_id": string,"run_id": string,"worker_count": number
                  }
                  Update: {
                    "amount_kobo"?: number,"authority_key"?: string | null,"authority_name"?: string | null,"authority_variants"?: (string)[],"created_at"?: string,"currency"?: string,"due_date"?: string | null,"id"?: string,"kind"?: string,"organisation_id"?: string,"run_id"?: string,"worker_count"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "statutory_remittances_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "statutory_remittances_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"stock_count_lines": {
                  Row: {
                    "count_id": string,"counted_qty_milli": number,"created_at": string,"expected_qty_milli": number,"id": string,"item_id": string,"organisation_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "count_id": string,"counted_qty_milli": number,"created_at"?: string,"expected_qty_milli": number,"id"?: string,"item_id": string,"organisation_id": string
                  }
                  Update: {
                    "count_id"?: string,"counted_qty_milli"?: number,"created_at"?: string,"expected_qty_milli"?: number,"id"?: string,"item_id"?: string,"organisation_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "stock_count_lines_count_fkey"
      columns: ["organisation_id","count_id"]
isOneToOne: false
      referencedRelation: "stock_counts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "stock_count_lines_item_fkey"
      columns: ["organisation_id","item_id"]
isOneToOne: false
      referencedRelation: "items"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "stock_count_lines_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"stock_counts": {
                  Row: {
                    "counted_on": string,"created_at": string,"created_by": string,"id": string,"note": string | null,"organisation_id": string,"store_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "counted_on": string,"created_at"?: string,"created_by": string,"id"?: string,"note"?: string | null,"organisation_id": string,"store_id": string
                  }
                  Update: {
                    "counted_on"?: string,"created_at"?: string,"created_by"?: string,"id"?: string,"note"?: string | null,"organisation_id"?: string,"store_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "stock_counts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "stock_counts_store_fkey"
      columns: ["organisation_id","store_id"]
isOneToOne: false
      referencedRelation: "stores"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"stock_movements": {
                  Row: {
                    "below_zero_override": boolean,"cost_entry_id": string | null,"count_id": string | null,"created_at": string,"created_by": string,"currency": string,"id": string,"item_id": string,"kind": string,"movement_date": string,"organisation_id": string,"project_id": string | null,"qty_milli": number,"reason": string | null,"site_id": string | null,"store_id": string,"supplier": string | null,"transfer_id": string | null,"unit_cost_kobo": number,"value_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "below_zero_override"?: boolean,"cost_entry_id"?: string | null,"count_id"?: string | null,"created_at"?: string,"created_by": string,"currency"?: string,"id"?: string,"item_id": string,"kind": string,"movement_date": string,"organisation_id": string,"project_id"?: string | null,"qty_milli": number,"reason"?: string | null,"site_id"?: string | null,"store_id": string,"supplier"?: string | null,"transfer_id"?: string | null,"unit_cost_kobo": number,"value_kobo": number
                  }
                  Update: {
                    "below_zero_override"?: boolean,"cost_entry_id"?: string | null,"count_id"?: string | null,"created_at"?: string,"created_by"?: string,"currency"?: string,"id"?: string,"item_id"?: string,"kind"?: string,"movement_date"?: string,"organisation_id"?: string,"project_id"?: string | null,"qty_milli"?: number,"reason"?: string | null,"site_id"?: string | null,"store_id"?: string,"supplier"?: string | null,"transfer_id"?: string | null,"unit_cost_kobo"?: number,"value_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "stock_movements_cost_entry_fkey"
      columns: ["organisation_id","cost_entry_id"]
isOneToOne: false
      referencedRelation: "cost_entries"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "stock_movements_count_fkey"
      columns: ["organisation_id","count_id"]
isOneToOne: false
      referencedRelation: "stock_counts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "stock_movements_item_fkey"
      columns: ["organisation_id","item_id"]
isOneToOne: false
      referencedRelation: "items"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "stock_movements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "stock_movements_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "stock_movements_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "stock_movements_store_fkey"
      columns: ["organisation_id","store_id"]
isOneToOne: false
      referencedRelation: "stores"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"stores": {
                  Row: {
                    "created_at": string,"created_by": string | null,"id": string,"keeper_membership_id": string | null,"name": string,"organisation_id": string,"site_id": string,"status": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"keeper_membership_id"?: string | null,"name": string,"organisation_id": string,"site_id": string,"status"?: string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"id"?: string,"keeper_membership_id"?: string | null,"name"?: string,"organisation_id"?: string,"site_id"?: string,"status"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "stores_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "stores_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"subscription_checkouts": {
                  Row: {
                    "amount_kobo": number,"created_at": string,"created_by": string,"currency": string,"id": string,"invoice_id": string,"organisation_id": string,"payment_reference": string,"provider_env": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"created_at"?: string,"created_by": string,"currency"?: string,"id"?: string,"invoice_id": string,"organisation_id": string,"payment_reference": string,"provider_env": string
                  }
                  Update: {
                    "amount_kobo"?: number,"created_at"?: string,"created_by"?: string,"currency"?: string,"id"?: string,"invoice_id"?: string,"organisation_id"?: string,"payment_reference"?: string,"provider_env"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "subscription_checkouts_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "subscription_invoices"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"subscription_credit_notes": {
                  Row: {
                    "created_at": string,"id": string,"invoice_id": string,"issue_date": string,"issued_by": string,"net_kobo": number,"number": string,"organisation_id": string,"reason": string,"refund_due": boolean,"total_kobo": number,"vat_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"invoice_id": string,"issue_date": string,"issued_by": string,"net_kobo": number,"number": string,"organisation_id": string,"reason": string,"refund_due": boolean,"total_kobo": number,"vat_kobo": number
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"invoice_id"?: string,"issue_date"?: string,"issued_by"?: string,"net_kobo"?: number,"number"?: string,"organisation_id"?: string,"reason"?: string,"refund_due"?: boolean,"total_kobo"?: number,"vat_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "subscription_credit_notes_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "subscription_invoices"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"subscription_invoice_lines": {
                  Row: {
                    "amount_kobo": number,"description": string,"id": string,"invoice_id": string,"kind": string,"line_no": number,"organisation_id": string,"quantity": number,"unit_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"description": string,"id"?: string,"invoice_id": string,"kind": string,"line_no": number,"organisation_id": string,"quantity": number,"unit_kobo": number
                  }
                  Update: {
                    "amount_kobo"?: number,"description"?: string,"id"?: string,"invoice_id"?: string,"kind"?: string,"line_no"?: number,"organisation_id"?: string,"quantity"?: number,"unit_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "subscription_invoice_lines_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "subscription_invoices"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"subscription_invoices": {
                  Row: {
                    "buyer_address": string | null,"buyer_name": string,"buyer_tin": string | null,"created_at": string,"credited": boolean,"currency": string,"cycle": string,"discount_bps": number,"discount_kobo": number,"due_date": string,"id": string,"issue_date": string,"kind": string,"net_kobo": number,"number": string,"organisation_id": string,"period_end": string,"period_start": string,"plan_code": string,"plan_version_id": string,"provider_env": string,"requested_by": string | null,"seller_tin": string | null,"seller_vat_registered": boolean,"subtotal_kobo": number,"total_kobo": number,"vat_kobo": number,"vat_rate_bps": number,"worker_count_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "buyer_address"?: string | null,"buyer_name": string,"buyer_tin"?: string | null,"created_at"?: string,"credited"?: boolean,"currency"?: string,"cycle": string,"discount_bps": number,"discount_kobo": number,"due_date": string,"id"?: string,"issue_date": string,"kind": string,"net_kobo": number,"number": string,"organisation_id": string,"period_end": string,"period_start": string,"plan_code": string,"plan_version_id": string,"provider_env"?: string,"requested_by"?: string | null,"seller_tin"?: string | null,"seller_vat_registered": boolean,"subtotal_kobo": number,"total_kobo": number,"vat_kobo": number,"vat_rate_bps": number,"worker_count_id"?: string | null
                  }
                  Update: {
                    "buyer_address"?: string | null,"buyer_name"?: string,"buyer_tin"?: string | null,"created_at"?: string,"credited"?: boolean,"currency"?: string,"cycle"?: string,"discount_bps"?: number,"discount_kobo"?: number,"due_date"?: string,"id"?: string,"issue_date"?: string,"kind"?: string,"net_kobo"?: number,"number"?: string,"organisation_id"?: string,"period_end"?: string,"period_start"?: string,"plan_code"?: string,"plan_version_id"?: string,"provider_env"?: string,"requested_by"?: string | null,"seller_tin"?: string | null,"seller_vat_registered"?: boolean,"subtotal_kobo"?: number,"total_kobo"?: number,"vat_kobo"?: number,"vat_rate_bps"?: number,"worker_count_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "subscription_invoices_count_fkey"
      columns: ["organisation_id","worker_count_id"]
isOneToOne: false
      referencedRelation: "subscription_worker_counts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "subscription_invoices_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "subscription_invoices_plan_version_id_fkey"
      columns: ["plan_version_id"]
isOneToOne: false
      referencedRelation: "subscription_plans"
      referencedColumns: ["id"]
    }
                  ]
                },"subscription_notices": {
                  Row: {
                    "claimed_at": string,"id": string,"invoice_id": string | null,"kind": string,"organisation_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "claimed_at"?: string,"id"?: string,"invoice_id"?: string | null,"kind": string,"organisation_id": string
                  }
                  Update: {
                    "claimed_at"?: string,"id"?: string,"invoice_id"?: string | null,"kind"?: string,"organisation_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "subscription_notices_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "subscription_invoices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "subscription_notices_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"subscription_payments": {
                  Row: {
                    "amount_kobo": number,"checkout_id": string,"currency": string,"id": string,"invoice_id": string,"method": string | null,"organisation_id": string,"paid_at": string,"provider": string,"provider_env": string,"receipt_number": string,"recorded_at": string,"transaction_reference": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"checkout_id": string,"currency": string,"id"?: string,"invoice_id": string,"method"?: string | null,"organisation_id": string,"paid_at": string,"provider": string,"provider_env": string,"receipt_number": string,"recorded_at"?: string,"transaction_reference": string
                  }
                  Update: {
                    "amount_kobo"?: number,"checkout_id"?: string,"currency"?: string,"id"?: string,"invoice_id"?: string,"method"?: string | null,"organisation_id"?: string,"paid_at"?: string,"provider"?: string,"provider_env"?: string,"receipt_number"?: string,"recorded_at"?: string,"transaction_reference"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "subscription_payments_checkout_fkey"
      columns: ["organisation_id","checkout_id"]
isOneToOne: false
      referencedRelation: "subscription_checkouts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "subscription_payments_invoice_fkey"
      columns: ["organisation_id","invoice_id"]
isOneToOne: false
      referencedRelation: "subscription_invoices"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"subscription_plans": {
                  Row: {
                    "annual_months": number,"band2_from": number,"band3_from": number,"code": string,"company_fee_kobo": number,"created_at": string,"currency": string,"effective_from": string,"effective_to": string | null,"id": string,"includes_workers": boolean,"lira_questions": number,"manager_logins": number | null,"name": string,"worker_lira": boolean,"worker_rate_band2_kobo": number,"worker_rate_band3_kobo": number,"worker_rate_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "annual_months"?: number,"band2_from"?: number,"band3_from"?: number,"code": string,"company_fee_kobo": number,"created_at"?: string,"currency"?: string,"effective_from": string,"effective_to"?: string | null,"id"?: string,"includes_workers": boolean,"lira_questions": number,"manager_logins"?: number | null,"name": string,"worker_lira": boolean,"worker_rate_band2_kobo": number,"worker_rate_band3_kobo": number,"worker_rate_kobo": number
                  }
                  Update: {
                    "annual_months"?: number,"band2_from"?: number,"band3_from"?: number,"code"?: string,"company_fee_kobo"?: number,"created_at"?: string,"currency"?: string,"effective_from"?: string,"effective_to"?: string | null,"id"?: string,"includes_workers"?: boolean,"lira_questions"?: number,"manager_logins"?: number | null,"name"?: string,"worker_lira"?: boolean,"worker_rate_band2_kobo"?: number,"worker_rate_band3_kobo"?: number,"worker_rate_kobo"?: number
                  }
                  Relationships: [
                    
                  ]
                },"subscription_worker_counts": {
                  Row: {
                    "counted_at": string,"id": string,"organisation_id": string,"period_end": string,"period_start": string,"worker_count": number,"worker_ids": (string)[]
                  }
                  ComputedFields: never
                  Insert: {
                    "counted_at"?: string,"id"?: string,"organisation_id": string,"period_end": string,"period_start": string,"worker_count": number,"worker_ids": (string)[]
                  }
                  Update: {
                    "counted_at"?: string,"id"?: string,"organisation_id"?: string,"period_end"?: string,"period_start"?: string,"worker_count"?: number,"worker_ids"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "subscription_worker_counts_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"supplier_bill_batches": {
                  Row: {
                    "bank_format": string,"file_path": string,"file_sha256": string,"first_downloaded_at": string | null,"id": string,"made_at": string,"made_by": string,"organisation_id": string,"paid_by": string | null,"paid_on": string | null,"payment_count": number,"status": string,"total_net_kobo": number,"void_reason": string | null,"voided_at": string | null,"voided_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "bank_format": string,"file_path": string,"file_sha256": string,"first_downloaded_at"?: string | null,"id": string,"made_at"?: string,"made_by": string,"organisation_id": string,"paid_by"?: string | null,"paid_on"?: string | null,"payment_count": number,"status"?: string,"total_net_kobo": number,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Update: {
                    "bank_format"?: string,"file_path"?: string,"file_sha256"?: string,"first_downloaded_at"?: string | null,"id"?: string,"made_at"?: string,"made_by"?: string,"organisation_id"?: string,"paid_by"?: string | null,"paid_on"?: string | null,"payment_count"?: number,"status"?: string,"total_net_kobo"?: number,"void_reason"?: string | null,"voided_at"?: string | null,"voided_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_bill_batches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"supplier_bill_bounces": {
                  Row: {
                    "id": string,"organisation_id": string,"payment_id": string,"reason": string,"recorded_at": string,"recorded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"organisation_id": string,"payment_id": string,"reason": string,"recorded_at"?: string,"recorded_by": string
                  }
                  Update: {
                    "id"?: string,"organisation_id"?: string,"payment_id"?: string,"reason"?: string,"recorded_at"?: string,"recorded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_bill_bounces_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supplier_bill_bounces_organisation_id_payment_id_fkey"
      columns: ["organisation_id","payment_id"]
isOneToOne: false
      referencedRelation: "supplier_bill_payments"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"supplier_bill_files": {
                  Row: {
                    "created_at": string,"file_ext": string,"file_name": string | null,"id": string,"organisation_id": string,"sha256": string | null,"size_bytes": number | null,"storage_path": string,"uploaded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"file_ext": string,"file_name"?: string | null,"id"?: string,"organisation_id": string,"sha256"?: string | null,"size_bytes"?: number | null,"storage_path": string,"uploaded_by": string
                  }
                  Update: {
                    "created_at"?: string,"file_ext"?: string,"file_name"?: string | null,"id"?: string,"organisation_id"?: string,"sha256"?: string | null,"size_bytes"?: number | null,"storage_path"?: string,"uploaded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_bill_files_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"supplier_bill_payments": {
                  Row: {
                    "bank_change_id": string,"batch_id": string,"bill_id": string,"cost_entry_id": string | null,"cost_kobo": number,"currency": string,"id": string,"net_kobo": number,"organisation_id": string,"paid_on": string | null,"status": string,"vat_kobo": number,"wht_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "bank_change_id": string,"batch_id": string,"bill_id": string,"cost_entry_id"?: string | null,"cost_kobo": number,"currency"?: string,"id"?: string,"net_kobo": number,"organisation_id": string,"paid_on"?: string | null,"status"?: string,"vat_kobo": number,"wht_kobo": number
                  }
                  Update: {
                    "bank_change_id"?: string,"batch_id"?: string,"bill_id"?: string,"cost_entry_id"?: string | null,"cost_kobo"?: number,"currency"?: string,"id"?: string,"net_kobo"?: number,"organisation_id"?: string,"paid_on"?: string | null,"status"?: string,"vat_kobo"?: number,"wht_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_bill_payments_organisation_id_bank_change_id_fkey"
      columns: ["organisation_id","bank_change_id"]
isOneToOne: false
      referencedRelation: "contractor_bank_changes"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "supplier_bill_payments_organisation_id_batch_id_fkey"
      columns: ["organisation_id","batch_id"]
isOneToOne: false
      referencedRelation: "supplier_bill_batches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "supplier_bill_payments_organisation_id_bill_id_fkey"
      columns: ["organisation_id","bill_id"]
isOneToOne: false
      referencedRelation: "supplier_bills"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "supplier_bill_payments_organisation_id_cost_entry_id_fkey"
      columns: ["organisation_id","cost_entry_id"]
isOneToOne: false
      referencedRelation: "cost_entries"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "supplier_bill_payments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"supplier_bills": {
                  Row: {
                    "amount_kobo": number,"authority": string,"cancel_reason": string | null,"cancelled_at": string | null,"cancelled_by": string | null,"category": string,"created_at": string,"created_by": string,"currency": string,"decided_at": string | null,"decided_by": string | null,"decision_note": string | null,"description": string | null,"due_date": string,"file_id": string | null,"id": string,"invoice_date": string,"invoice_number": string,"net_kobo": number | null,"organisation_id": string,"payee_name": string,"payee_resident": boolean,"payee_tin": string | null,"purchase_request_id": string | null,"status": string,"supplier_id": string,"tax_basis": string,"tax_reason": string | null,"total_kobo": number | null,"touched_by": (string)[],"updated_at": string,"vat_claimable": boolean,"vat_kobo": number,"vat_to_remit_kobo": number | null,"wht_kobo": number,"wht_rate_bps": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"authority": string,"cancel_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"category": string,"created_at"?: string,"created_by": string,"currency"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"decision_note"?: string | null,"description"?: string | null,"due_date": string,"file_id"?: string | null,"id": string,"invoice_date": string,"invoice_number": string,"net_kobo"?: never,"organisation_id": string,"payee_name": string,"payee_resident": boolean,"payee_tin"?: string | null,"purchase_request_id"?: string | null,"status"?: string,"supplier_id": string,"tax_basis": string,"tax_reason"?: string | null,"total_kobo"?: never,"touched_by": (string)[],"updated_at"?: string,"vat_claimable"?: boolean,"vat_kobo"?: number,"vat_to_remit_kobo"?: never,"wht_kobo": number,"wht_rate_bps"?: number | null
                  }
                  Update: {
                    "amount_kobo"?: number,"authority"?: string,"cancel_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"category"?: string,"created_at"?: string,"created_by"?: string,"currency"?: string,"decided_at"?: string | null,"decided_by"?: string | null,"decision_note"?: string | null,"description"?: string | null,"due_date"?: string,"file_id"?: string | null,"id"?: string,"invoice_date"?: string,"invoice_number"?: string,"net_kobo"?: never,"organisation_id"?: string,"payee_name"?: string,"payee_resident"?: boolean,"payee_tin"?: string | null,"purchase_request_id"?: string | null,"status"?: string,"supplier_id"?: string,"tax_basis"?: string,"tax_reason"?: string | null,"total_kobo"?: never,"touched_by"?: (string)[],"updated_at"?: string,"vat_claimable"?: boolean,"vat_kobo"?: number,"vat_to_remit_kobo"?: never,"wht_kobo"?: number,"wht_rate_bps"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "supplier_bills_organisation_id_file_id_fkey"
      columns: ["organisation_id","file_id"]
isOneToOne: false
      referencedRelation: "supplier_bill_files"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "supplier_bills_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "supplier_bills_organisation_id_purchase_request_id_fkey"
      columns: ["organisation_id","purchase_request_id"]
isOneToOne: false
      referencedRelation: "purchase_requests"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "supplier_bills_organisation_id_supplier_id_fkey"
      columns: ["organisation_id","supplier_id"]
isOneToOne: false
      referencedRelation: "contractors"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"survey_questions": {
                  Row: {
                    "id": string,"kind": string,"options": (string)[],"organisation_id": string,"position": number,"prompt": string,"survey_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "id"?: string,"kind": string,"options"?: (string)[],"organisation_id": string,"position": number,"prompt": string,"survey_id": string
                  }
                  Update: {
                    "id"?: string,"kind"?: string,"options"?: (string)[],"organisation_id"?: string,"position"?: number,"prompt"?: string,"survey_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "survey_questions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "survey_questions_survey_fkey"
      columns: ["organisation_id","survey_id"]
isOneToOne: false
      referencedRelation: "surveys"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"survey_results": {
                  Row: {
                    "answers": number,"counts": NonNullable<Json>,"id": string,"organisation_id": string,"question_id": string,"survey_id": string,"texts": (string)[]
                  }
                  ComputedFields: never
                  Insert: {
                    "answers": number,"counts"?: NonNullable<Json>,"id"?: string,"organisation_id": string,"question_id": string,"survey_id": string,"texts"?: (string)[]
                  }
                  Update: {
                    "answers"?: number,"counts"?: NonNullable<Json>,"id"?: string,"organisation_id"?: string,"question_id"?: string,"survey_id"?: string,"texts"?: (string)[]
                  }
                  Relationships: [
                    {
      foreignKeyName: "survey_results_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "survey_results_question_fkey"
      columns: ["organisation_id","question_id"]
isOneToOne: false
      referencedRelation: "survey_questions"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "survey_results_survey_fkey"
      columns: ["organisation_id","survey_id"]
isOneToOne: false
      referencedRelation: "surveys"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"surveys": {
                  Row: {
                    "answers": number | null,"audience": string,"closed_at": string | null,"created_at": string,"created_by": string,"group_id": string | null,"group_name": string | null,"id": string,"intro": string | null,"opened_at": string | null,"organisation_id": string,"people_asked": number | null,"status": string,"title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "answers"?: number | null,"audience"?: string,"closed_at"?: string | null,"created_at"?: string,"created_by": string,"group_id"?: string | null,"group_name"?: string | null,"id"?: string,"intro"?: string | null,"opened_at"?: string | null,"organisation_id": string,"people_asked"?: number | null,"status"?: string,"title": string
                  }
                  Update: {
                    "answers"?: number | null,"audience"?: string,"closed_at"?: string | null,"created_at"?: string,"created_by"?: string,"group_id"?: string | null,"group_name"?: string | null,"id"?: string,"intro"?: string | null,"opened_at"?: string | null,"organisation_id"?: string,"people_asked"?: number | null,"status"?: string,"title"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "surveys_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"tablet_devices": {
                  Row: {
                    "created_at": string,"created_by": string,"id": string,"last_seen_at": string | null,"name": string,"organisation_id": string,"registered_at": string | null,"site_id": string,"switched_off_at": string | null,"switched_off_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"id"?: string,"last_seen_at"?: string | null,"name": string,"organisation_id": string,"registered_at"?: string | null,"site_id": string,"switched_off_at"?: string | null,"switched_off_by"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"id"?: string,"last_seen_at"?: string | null,"name"?: string,"organisation_id"?: string,"registered_at"?: string | null,"site_id"?: string,"switched_off_at"?: string | null,"switched_off_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "tablet_devices_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tablet_devices_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"tablet_punches": {
                  Row: {
                    "client_event_id": string,"created_at": string,"device_id": string,"organisation_id": string,"punch_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_event_id": string,"created_at"?: string,"device_id": string,"organisation_id": string,"punch_id": string,"worker_id": string
                  }
                  Update: {
                    "client_event_id"?: string,"created_at"?: string,"device_id"?: string,"organisation_id"?: string,"punch_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "tablet_punches_device_fkey"
      columns: ["organisation_id","device_id"]
isOneToOne: false
      referencedRelation: "tablet_devices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "tablet_punches_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tablet_punches_punch_fkey"
      columns: ["organisation_id","punch_id"]
isOneToOne: false
      referencedRelation: "punches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "tablet_punches_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"tablet_refusals": {
                  Row: {
                    "client_event_id": string,"created_at": string,"device_id": string,"happened_at": string,"id": string,"organisation_id": string,"reason": string,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "client_event_id": string,"created_at"?: string,"device_id": string,"happened_at"?: string,"id"?: string,"organisation_id": string,"reason": string,"worker_id"?: string | null
                  }
                  Update: {
                    "client_event_id"?: string,"created_at"?: string,"device_id"?: string,"happened_at"?: string,"id"?: string,"organisation_id"?: string,"reason"?: string,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "tablet_refusals_device_fkey"
      columns: ["organisation_id","device_id"]
isOneToOne: false
      referencedRelation: "tablet_devices"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "tablet_refusals_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "tablet_refusals_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"tax_rule_sets": {
                  Row: {
                    "adviser_confirmed_at": string | null,"adviser_confirmed_by": string | null,"adviser_note": string | null,"created_at": string,"created_by": string | null,"currency": string,"effective_from": string,"effective_to": string | null,"id": string,"loss_of_office_exempt_kobo": number,"name": string,"organisation_id": string,"policy": NonNullable<Json>,"reason": string,"rules": NonNullable<Json>,"source_label": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "adviser_confirmed_at"?: string | null,"adviser_confirmed_by"?: string | null,"adviser_note"?: string | null,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"effective_from": string,"effective_to"?: string | null,"id"?: string,"loss_of_office_exempt_kobo"?: number,"name": string,"organisation_id": string,"policy": NonNullable<Json>,"reason": string,"rules": NonNullable<Json>,"source_label"?: string | null
                  }
                  Update: {
                    "adviser_confirmed_at"?: string | null,"adviser_confirmed_by"?: string | null,"adviser_note"?: string | null,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"effective_from"?: string,"effective_to"?: string | null,"id"?: string,"loss_of_office_exempt_kobo"?: number,"name"?: string,"organisation_id"?: string,"policy"?: NonNullable<Json>,"reason"?: string,"rules"?: NonNullable<Json>,"source_label"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "tax_rule_sets_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"timesheet_corrections": {
                  Row: {
                    "actor_id": string,"corrected_at": string | null,"created_at": string,"id": string,"kind": string,"line_id": string,"minutes": number | null,"organisation_id": string,"ot_minutes": number | null,"punch_id": string | null,"reason": string,"seq": number,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string,"corrected_at"?: string | null,"created_at"?: string,"id"?: string,"kind": string,"line_id": string,"minutes"?: number | null,"organisation_id": string,"ot_minutes"?: number | null,"punch_id"?: string | null,"reason": string,"seq"?: never,"worker_id": string
                  }
                  Update: {
                    "actor_id"?: string,"corrected_at"?: string | null,"created_at"?: string,"id"?: string,"kind"?: string,"line_id"?: string,"minutes"?: number | null,"organisation_id"?: string,"ot_minutes"?: number | null,"punch_id"?: string | null,"reason"?: string,"seq"?: never,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "timesheet_corrections_line_fkey"
      columns: ["organisation_id","line_id","worker_id"]
isOneToOne: false
      referencedRelation: "timesheet_lines"
      referencedColumns: ["organisation_id","id","worker_id"]
    },{
      foreignKeyName: "timesheet_corrections_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "timesheet_corrections_punch_fkey"
      columns: ["organisation_id","punch_id"]
isOneToOne: false
      referencedRelation: "punches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "timesheet_corrections_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"timesheet_decisions": {
                  Row: {
                    "actor_id": string,"created_at": string,"decision": string,"early_minutes": number,"exceptions": (string)[],"id": string,"late_minutes": number,"line_id": string,"needs_review": boolean,"organisation_id": string,"ot_minutes": number,"reason": string | null,"scheduled_minutes": number,"seq": number,"worked_minutes": number,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string,"created_at"?: string,"decision": string,"early_minutes": number,"exceptions"?: (string)[],"id"?: string,"late_minutes": number,"line_id": string,"needs_review"?: boolean,"organisation_id": string,"ot_minutes": number,"reason"?: string | null,"scheduled_minutes": number,"seq"?: never,"worked_minutes": number,"worker_id": string
                  }
                  Update: {
                    "actor_id"?: string,"created_at"?: string,"decision"?: string,"early_minutes"?: number,"exceptions"?: (string)[],"id"?: string,"late_minutes"?: number,"line_id"?: string,"needs_review"?: boolean,"organisation_id"?: string,"ot_minutes"?: number,"reason"?: string | null,"scheduled_minutes"?: number,"seq"?: never,"worked_minutes"?: number,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "timesheet_decisions_line_fkey"
      columns: ["organisation_id","line_id","worker_id"]
isOneToOne: false
      referencedRelation: "timesheet_lines"
      referencedColumns: ["organisation_id","id","worker_id"]
    },{
      foreignKeyName: "timesheet_decisions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "timesheet_decisions_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"timesheet_lines": {
                  Row: {
                    "break_minutes": number,"break_ot_minutes": number,"break_state": string | null,"created_at": string,"decided_at": string | null,"early_minutes": number,"exceptions": (string)[],"id": string,"in_punch_id": string | null,"late_minutes": number,"needs_review": boolean,"no_shift_punch_id": string | null,"organisation_id": string,"ot_minutes": number,"out_punch_id": string | null,"post_id": string | null,"scheduled_minutes": number,"shift_assignment_id": string | null,"shift_id": string | null,"site_id": string | null,"status": string,"timesheet_id": string,"updated_at": string,"work_date": string,"work_unit_id": string | null,"worked_minutes": number,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "break_minutes"?: number,"break_ot_minutes"?: number,"break_state"?: string | null,"created_at"?: string,"decided_at"?: string | null,"early_minutes"?: number,"exceptions"?: (string)[],"id"?: string,"in_punch_id"?: string | null,"late_minutes"?: number,"needs_review"?: boolean,"no_shift_punch_id"?: string | null,"organisation_id": string,"ot_minutes"?: number,"out_punch_id"?: string | null,"post_id"?: string | null,"scheduled_minutes"?: number,"shift_assignment_id"?: string | null,"shift_id"?: string | null,"site_id"?: string | null,"status"?: string,"timesheet_id": string,"updated_at"?: string,"work_date": string,"work_unit_id"?: string | null,"worked_minutes"?: number,"worker_id": string
                  }
                  Update: {
                    "break_minutes"?: number,"break_ot_minutes"?: number,"break_state"?: string | null,"created_at"?: string,"decided_at"?: string | null,"early_minutes"?: number,"exceptions"?: (string)[],"id"?: string,"in_punch_id"?: string | null,"late_minutes"?: number,"needs_review"?: boolean,"no_shift_punch_id"?: string | null,"organisation_id"?: string,"ot_minutes"?: number,"out_punch_id"?: string | null,"post_id"?: string | null,"scheduled_minutes"?: number,"shift_assignment_id"?: string | null,"shift_id"?: string | null,"site_id"?: string | null,"status"?: string,"timesheet_id"?: string,"updated_at"?: string,"work_date"?: string,"work_unit_id"?: string | null,"worked_minutes"?: number,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "timesheet_lines_assignment_fkey"
      columns: ["organisation_id","shift_assignment_id"]
isOneToOne: false
      referencedRelation: "shift_assignments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "timesheet_lines_in_punch_fkey"
      columns: ["organisation_id","in_punch_id"]
isOneToOne: false
      referencedRelation: "punches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "timesheet_lines_no_shift_punch_fkey"
      columns: ["organisation_id","no_shift_punch_id"]
isOneToOne: false
      referencedRelation: "punches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "timesheet_lines_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "timesheet_lines_out_punch_fkey"
      columns: ["organisation_id","out_punch_id"]
isOneToOne: false
      referencedRelation: "punches"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "timesheet_lines_post_fkey"
      columns: ["organisation_id","post_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "timesheet_lines_shift_fkey"
      columns: ["organisation_id","shift_id"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "timesheet_lines_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "timesheet_lines_timesheet_fkey"
      columns: ["organisation_id","timesheet_id","worker_id"]
isOneToOne: false
      referencedRelation: "timesheets"
      referencedColumns: ["organisation_id","id","worker_id"]
    },{
      foreignKeyName: "timesheet_lines_work_unit_fkey"
      columns: ["organisation_id","work_unit_id"]
isOneToOne: false
      referencedRelation: "work_units"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "timesheet_lines_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"timesheets": {
                  Row: {
                    "created_at": string,"id": string,"organisation_id": string,"period_end": string,"period_start": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"organisation_id": string,"period_end": string,"period_start": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"organisation_id"?: string,"period_end"?: string,"period_start"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "timesheets_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "timesheets_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"training_assignments": {
                  Row: {
                    "assigned_at": string,"assigned_by": string,"cancel_reason": string | null,"cancelled_at": string | null,"cancelled_by": string | null,"certificate_id": string | null,"completed_on": string | null,"confirmed_at": string | null,"confirmed_by": string | null,"course_id": string,"due_on": string | null,"id": string,"note": string | null,"organisation_id": string,"said_done_at": string | null,"sent_back_reason": string | null,"status": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "assigned_at"?: string,"assigned_by": string,"cancel_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"certificate_id"?: string | null,"completed_on"?: string | null,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"course_id": string,"due_on"?: string | null,"id"?: string,"note"?: string | null,"organisation_id": string,"said_done_at"?: string | null,"sent_back_reason"?: string | null,"status"?: string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "assigned_at"?: string,"assigned_by"?: string,"cancel_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"certificate_id"?: string | null,"completed_on"?: string | null,"confirmed_at"?: string | null,"confirmed_by"?: string | null,"course_id"?: string,"due_on"?: string | null,"id"?: string,"note"?: string | null,"organisation_id"?: string,"said_done_at"?: string | null,"sent_back_reason"?: string | null,"status"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "training_assignments_certificate_fkey"
      columns: ["organisation_id","certificate_id"]
isOneToOne: false
      referencedRelation: "worker_certificates"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "training_assignments_course_fkey"
      columns: ["organisation_id","course_id"]
isOneToOne: false
      referencedRelation: "training_courses"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "training_assignments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "training_assignments_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"training_courses": {
                  Row: {
                    "certificate_type_id": string | null,"created_at": string,"created_by": string,"description": string | null,"id": string,"link": string | null,"name": string,"organisation_id": string,"status": string,"updated_at": string,"valid_months": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "certificate_type_id"?: string | null,"created_at"?: string,"created_by": string,"description"?: string | null,"id"?: string,"link"?: string | null,"name": string,"organisation_id": string,"status"?: string,"updated_at"?: string,"valid_months"?: number | null
                  }
                  Update: {
                    "certificate_type_id"?: string | null,"created_at"?: string,"created_by"?: string,"description"?: string | null,"id"?: string,"link"?: string | null,"name"?: string,"organisation_id"?: string,"status"?: string,"updated_at"?: string,"valid_months"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "training_courses_certificate_fkey"
      columns: ["organisation_id","certificate_type_id"]
isOneToOne: false
      referencedRelation: "certificate_types"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "training_courses_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"two_step_rules": {
                  Row: {
                    "created_at": string,"created_by": string,"id": string,"organisation_id": string,"seq": number,"who": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"id"?: string,"organisation_id": string,"seq"?: never,"who": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"id"?: string,"organisation_id"?: string,"seq"?: never,"who"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "two_step_rules_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"vat_rates": {
                  Row: {
                    "created_at": string,"created_by": string | null,"effective_from": string,"effective_to": string | null,"id": string,"organisation_id": string,"rate_bps": number,"reason": string,"source_label": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"effective_from": string,"effective_to"?: string | null,"id"?: string,"organisation_id": string,"rate_bps": number,"reason": string,"source_label"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"effective_from"?: string,"effective_to"?: string | null,"id"?: string,"organisation_id"?: string,"rate_bps"?: number,"reason"?: string,"source_label"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "vat_rates_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"vat_withholding_proof_items": {
                  Row: {
                    "allocation_id": string,"client_id": string,"created_at": string,"id": string,"organisation_id": string,"proof_id": string,"vat_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "allocation_id": string,"client_id": string,"created_at"?: string,"id"?: string,"organisation_id": string,"proof_id": string,"vat_kobo": number
                  }
                  Update: {
                    "allocation_id"?: string,"client_id"?: string,"created_at"?: string,"id"?: string,"organisation_id"?: string,"proof_id"?: string,"vat_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "vat_withholding_proof_items_allocation_fkey"
      columns: ["organisation_id","allocation_id"]
isOneToOne: false
      referencedRelation: "payment_allocations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "vat_withholding_proof_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "vat_withholding_proof_items_proof_fkey"
      columns: ["organisation_id","proof_id","client_id"]
isOneToOne: false
      referencedRelation: "vat_withholding_proofs"
      referencedColumns: ["organisation_id","id","client_id"]
    }
                  ]
                },"vat_withholding_proof_voids": {
                  Row: {
                    "created_at": string,"id": string,"organisation_id": string,"proof_id": string,"reason": string,"voided_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"organisation_id": string,"proof_id": string,"reason": string,"voided_by": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"organisation_id"?: string,"proof_id"?: string,"reason"?: string,"voided_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "vat_withholding_proof_voids_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "vat_withholding_proof_voids_proof_fkey"
      columns: ["organisation_id","proof_id"]
isOneToOne: false
      referencedRelation: "vat_withholding_proofs"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"vat_withholding_proofs": {
                  Row: {
                    "amount_kobo": number,"client_id": string,"created_at": string,"currency": string,"id": string,"issued_on": string,"kind": string,"organisation_id": string,"recorded_by": string,"reference": string,"scan_path": string | null,"scan_sha256": string | null,"scan_size_bytes": number | null,"scan_type": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"client_id": string,"created_at"?: string,"currency"?: string,"id"?: string,"issued_on": string,"kind": string,"organisation_id": string,"recorded_by": string,"reference": string,"scan_path"?: string | null,"scan_sha256"?: string | null,"scan_size_bytes"?: number | null,"scan_type"?: string | null
                  }
                  Update: {
                    "amount_kobo"?: number,"client_id"?: string,"created_at"?: string,"currency"?: string,"id"?: string,"issued_on"?: string,"kind"?: string,"organisation_id"?: string,"recorded_by"?: string,"reference"?: string,"scan_path"?: string | null,"scan_sha256"?: string | null,"scan_size_bytes"?: number | null,"scan_type"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "vat_withholding_proofs_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "vat_withholding_proofs_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"wht_credit_note_items": {
                  Row: {
                    "allocation_id": string,"client_id": string,"created_at": string,"id": string,"organisation_id": string,"wht_credit_note_id": string,"wht_kobo": number
                  }
                  ComputedFields: never
                  Insert: {
                    "allocation_id": string,"client_id": string,"created_at"?: string,"id"?: string,"organisation_id": string,"wht_credit_note_id": string,"wht_kobo": number
                  }
                  Update: {
                    "allocation_id"?: string,"client_id"?: string,"created_at"?: string,"id"?: string,"organisation_id"?: string,"wht_credit_note_id"?: string,"wht_kobo"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "wht_credit_note_items_allocation_fkey"
      columns: ["organisation_id","allocation_id"]
isOneToOne: false
      referencedRelation: "payment_allocations"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "wht_credit_note_items_note_fkey"
      columns: ["organisation_id","wht_credit_note_id","client_id"]
isOneToOne: false
      referencedRelation: "wht_credit_notes"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "wht_credit_note_items_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"wht_credit_note_voids": {
                  Row: {
                    "created_at": string,"id": string,"organisation_id": string,"reason": string,"voided_by": string,"wht_credit_note_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"id"?: string,"organisation_id": string,"reason": string,"voided_by": string,"wht_credit_note_id": string
                  }
                  Update: {
                    "created_at"?: string,"id"?: string,"organisation_id"?: string,"reason"?: string,"voided_by"?: string,"wht_credit_note_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "wht_credit_note_voids_note_fkey"
      columns: ["organisation_id","wht_credit_note_id"]
isOneToOne: false
      referencedRelation: "wht_credit_notes"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "wht_credit_note_voids_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"wht_credit_notes": {
                  Row: {
                    "amount_kobo": number,"client_id": string,"created_at": string,"currency": string,"id": string,"invoice_id": string | null,"issued_on": string,"organisation_id": string,"recorded_by": string,"reference": string,"scan_path": string | null,"scan_sha256": string | null,"scan_size_bytes": number | null,"scan_type": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo": number,"client_id": string,"created_at"?: string,"currency"?: string,"id"?: string,"invoice_id"?: string | null,"issued_on": string,"organisation_id": string,"recorded_by": string,"reference": string,"scan_path"?: string | null,"scan_sha256"?: string | null,"scan_size_bytes"?: number | null,"scan_type"?: string | null
                  }
                  Update: {
                    "amount_kobo"?: number,"client_id"?: string,"created_at"?: string,"currency"?: string,"id"?: string,"invoice_id"?: string | null,"issued_on"?: string,"organisation_id"?: string,"recorded_by"?: string,"reference"?: string,"scan_path"?: string | null,"scan_sha256"?: string | null,"scan_size_bytes"?: number | null,"scan_type"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "wht_credit_notes_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "wht_credit_notes_invoice_fkey"
      columns: ["organisation_id","invoice_id","client_id"]
isOneToOne: false
      referencedRelation: "invoices"
      referencedColumns: ["organisation_id","id","client_id"]
    },{
      foreignKeyName: "wht_credit_notes_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"work_rules": {
                  Row: {
                    "block_over_cap": boolean,"break_after_minutes": number,"break_billing": string,"break_minutes": number,"break_mode": string,"break_paid": boolean,"cap_day_minutes": number | null,"cap_night_minutes": number | null,"created_at": string,"created_by": string | null,"effective_from": string,"id": string,"organisation_id": string,"ot_after_minutes": number | null,"ot_holiday_bps": number | null,"ot_rest_day_bps": number | null,"ot_weekday_bps": number | null,"seq": number,"warn_rest_day": boolean
                  }
                  ComputedFields: never
                  Insert: {
                    "block_over_cap"?: boolean,"break_after_minutes"?: number,"break_billing"?: string,"break_minutes"?: number,"break_mode"?: string,"break_paid"?: boolean,"cap_day_minutes"?: number | null,"cap_night_minutes"?: number | null,"created_at"?: string,"created_by"?: string | null,"effective_from": string,"id"?: string,"organisation_id": string,"ot_after_minutes"?: number | null,"ot_holiday_bps"?: number | null,"ot_rest_day_bps"?: number | null,"ot_weekday_bps"?: number | null,"seq"?: never,"warn_rest_day"?: boolean
                  }
                  Update: {
                    "block_over_cap"?: boolean,"break_after_minutes"?: number,"break_billing"?: string,"break_minutes"?: number,"break_mode"?: string,"break_paid"?: boolean,"cap_day_minutes"?: number | null,"cap_night_minutes"?: number | null,"created_at"?: string,"created_by"?: string | null,"effective_from"?: string,"id"?: string,"organisation_id"?: string,"ot_after_minutes"?: number | null,"ot_holiday_bps"?: number | null,"ot_rest_day_bps"?: number | null,"ot_weekday_bps"?: number | null,"seq"?: never,"warn_rest_day"?: boolean
                  }
                  Relationships: [
                    {
      foreignKeyName: "work_rules_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"work_units": {
                  Row: {
                    "approved_decision_id": string | null,"billable": boolean,"cancel_reason": string | null,"cancelled_at": string | null,"cancelled_by": string | null,"cancelled_by_decision_id": string | null,"contract_id": string,"contract_type": string,"created_at": string,"description": string | null,"id": string,"kind": string,"organisation_id": string,"ot_minutes": number,"post_id": string | null,"project_id": string | null,"quantity": number | null,"quantity_minutes": number,"rate_band": string | null,"rate_role": string | null,"recorded_by": string | null,"shift_id": string | null,"site_id": string,"status": string,"timesheet_line_id": string | null,"unit": string,"work_date": string,"worker_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "approved_decision_id"?: string | null,"billable": boolean,"cancel_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"cancelled_by_decision_id"?: string | null,"contract_id": string,"contract_type": string,"created_at"?: string,"description"?: string | null,"id"?: string,"kind"?: string,"organisation_id": string,"ot_minutes"?: number,"post_id"?: string | null,"project_id"?: string | null,"quantity"?: number | null,"quantity_minutes": number,"rate_band"?: string | null,"rate_role"?: string | null,"recorded_by"?: string | null,"shift_id"?: string | null,"site_id": string,"status"?: string,"timesheet_line_id"?: string | null,"unit": string,"work_date": string,"worker_id"?: string | null
                  }
                  Update: {
                    "approved_decision_id"?: string | null,"billable"?: boolean,"cancel_reason"?: string | null,"cancelled_at"?: string | null,"cancelled_by"?: string | null,"cancelled_by_decision_id"?: string | null,"contract_id"?: string,"contract_type"?: string,"created_at"?: string,"description"?: string | null,"id"?: string,"kind"?: string,"organisation_id"?: string,"ot_minutes"?: number,"post_id"?: string | null,"project_id"?: string | null,"quantity"?: number | null,"quantity_minutes"?: number,"rate_band"?: string | null,"rate_role"?: string | null,"recorded_by"?: string | null,"shift_id"?: string | null,"site_id"?: string,"status"?: string,"timesheet_line_id"?: string | null,"unit"?: string,"work_date"?: string,"worker_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "work_units_approved_decision_fkey"
      columns: ["organisation_id","approved_decision_id","timesheet_line_id"]
isOneToOne: false
      referencedRelation: "timesheet_decisions"
      referencedColumns: ["organisation_id","id","line_id"]
    },{
      foreignKeyName: "work_units_cancelled_decision_fkey"
      columns: ["organisation_id","cancelled_by_decision_id","timesheet_line_id"]
isOneToOne: false
      referencedRelation: "timesheet_decisions"
      referencedColumns: ["organisation_id","id","line_id"]
    },{
      foreignKeyName: "work_units_contract_fkey"
      columns: ["organisation_id","contract_id"]
isOneToOne: false
      referencedRelation: "contracts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "work_units_line_fkey"
      columns: ["organisation_id","timesheet_line_id","worker_id"]
isOneToOne: false
      referencedRelation: "timesheet_lines"
      referencedColumns: ["organisation_id","id","worker_id"]
    },{
      foreignKeyName: "work_units_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "work_units_post_fkey"
      columns: ["organisation_id","post_id","contract_id","site_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id","contract_id","site_id"]
    },{
      foreignKeyName: "work_units_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "work_units_shift_fkey"
      columns: ["organisation_id","shift_id"]
isOneToOne: false
      referencedRelation: "shifts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "work_units_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "work_units_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_assignments": {
                  Row: {
                    "client_id": string | null,"created_at": string,"created_by": string | null,"effective_from": string,"effective_to": string | null,"id": string,"organisation_id": string,"project_id": string | null,"site_id": string | null,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "client_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"effective_from": string,"effective_to"?: string | null,"id"?: string,"organisation_id": string,"project_id"?: string | null,"site_id"?: string | null,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "client_id"?: string | null,"created_at"?: string,"created_by"?: string | null,"effective_from"?: string,"effective_to"?: string | null,"id"?: string,"organisation_id"?: string,"project_id"?: string | null,"site_id"?: string | null,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_assignments_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_assignments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_assignments_project_fkey"
      columns: ["organisation_id","project_id"]
isOneToOne: false
      referencedRelation: "projects"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_assignments_site_fkey"
      columns: ["organisation_id","site_id"]
isOneToOne: false
      referencedRelation: "sites"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_assignments_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_certificates": {
                  Row: {
                    "certificate_type_id": string,"checked_at": string | null,"checked_by": string | null,"created_at": string,"created_by": string,"ended_at": string | null,"ended_by": string | null,"expires_on": string | null,"file_id": string | null,"id": string,"issued_on": string | null,"number_enc": string | null,"number_last4": string | null,"organisation_id": string,"rejected_reason": string | null,"removed_reason": string | null,"replaced_by": string | null,"source": string,"status": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "certificate_type_id": string,"checked_at"?: string | null,"checked_by"?: string | null,"created_at"?: string,"created_by": string,"ended_at"?: string | null,"ended_by"?: string | null,"expires_on"?: string | null,"file_id"?: string | null,"id": string,"issued_on"?: string | null,"number_enc"?: string | null,"number_last4"?: string | null,"organisation_id": string,"rejected_reason"?: string | null,"removed_reason"?: string | null,"replaced_by"?: string | null,"source": string,"status"?: string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "certificate_type_id"?: string,"checked_at"?: string | null,"checked_by"?: string | null,"created_at"?: string,"created_by"?: string,"ended_at"?: string | null,"ended_by"?: string | null,"expires_on"?: string | null,"file_id"?: string | null,"id"?: string,"issued_on"?: string | null,"number_enc"?: string | null,"number_last4"?: string | null,"organisation_id"?: string,"rejected_reason"?: string | null,"removed_reason"?: string | null,"replaced_by"?: string | null,"source"?: string,"status"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_certificates_file_fkey"
      columns: ["organisation_id","file_id"]
isOneToOne: false
      referencedRelation: "certificate_files"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_certificates_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_certificates_replaced_fkey"
      columns: ["organisation_id","replaced_by"]
isOneToOne: false
      referencedRelation: "worker_certificates"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_certificates_type_fkey"
      columns: ["organisation_id","certificate_type_id"]
isOneToOne: false
      referencedRelation: "certificate_types"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_certificates_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_change_requests": {
                  Row: {
                    "created_at": string,"details": string,"id": string,"organisation_id": string,"requested_by": string,"resolution_note": string | null,"resolved_at": string | null,"resolved_by": string | null,"status": Database["public"]['Enums']["worker_change_request_status"],"topic": Database["public"]['Enums']["worker_change_topic"],"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"details": string,"id"?: string,"organisation_id": string,"requested_by"?: string,"resolution_note"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"status"?: Database["public"]['Enums']["worker_change_request_status"],"topic": Database["public"]['Enums']["worker_change_topic"],"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"details"?: string,"id"?: string,"organisation_id"?: string,"requested_by"?: string,"resolution_note"?: string | null,"resolved_at"?: string | null,"resolved_by"?: string | null,"status"?: Database["public"]['Enums']["worker_change_request_status"],"topic"?: Database["public"]['Enums']["worker_change_topic"],"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_change_requests_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_change_requests_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_checklist_events": {
                  Row: {
                    "at": string,"by_person": boolean,"by_user_id": string | null,"checklist_id": string,"counts_from": string | null,"id": string,"kind": string,"note": string | null,"organisation_id": string,"seq": number,"task_id": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "at"?: string,"by_person"?: boolean,"by_user_id"?: string | null,"checklist_id": string,"counts_from"?: string | null,"id"?: string,"kind": string,"note"?: string | null,"organisation_id": string,"seq"?: never,"task_id"?: string | null,"worker_id": string
                  }
                  Update: {
                    "at"?: string,"by_person"?: boolean,"by_user_id"?: string | null,"checklist_id"?: string,"counts_from"?: string | null,"id"?: string,"kind"?: string,"note"?: string | null,"organisation_id"?: string,"seq"?: never,"task_id"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_checklist_events_list_fkey"
      columns: ["organisation_id","checklist_id"]
isOneToOne: false
      referencedRelation: "worker_checklists"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_checklist_events_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_checklist_events_task_fkey"
      columns: ["organisation_id","task_id"]
isOneToOne: false
      referencedRelation: "worker_checklist_tasks"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_checklist_events_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_checklist_tasks": {
                  Row: {
                    "check_kind": string | null,"checklist_id": string,"document_type_id": string | null,"id": string,"late_from": string | null,"manager_user_id": string | null,"not_before": string,"offset_days": number,"organisation_id": string,"position": number,"responsible": string,"title": string,"was_check": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "check_kind"?: string | null,"checklist_id": string,"document_type_id"?: string | null,"id"?: string,"late_from"?: string | null,"manager_user_id"?: string | null,"not_before": string,"offset_days": number,"organisation_id": string,"position": number,"responsible": string,"title": string,"was_check"?: string | null,"worker_id": string
                  }
                  Update: {
                    "check_kind"?: string | null,"checklist_id"?: string,"document_type_id"?: string | null,"id"?: string,"late_from"?: string | null,"manager_user_id"?: string | null,"not_before"?: string,"offset_days"?: number,"organisation_id"?: string,"position"?: number,"responsible"?: string,"title"?: string,"was_check"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_checklist_tasks_list_fkey"
      columns: ["organisation_id","checklist_id"]
isOneToOne: false
      referencedRelation: "worker_checklists"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_checklist_tasks_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_checklist_tasks_type_fkey"
      columns: ["organisation_id","document_type_id"]
isOneToOne: false
      referencedRelation: "document_types"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_checklist_tasks_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_checklists": {
                  Row: {
                    "chosen_date": boolean,"counts_from": string,"ended_at": string | null,"ended_by": string | null,"ended_why": string | null,"facts_from": string | null,"id": string,"kind": string,"name": string,"organisation_id": string,"reason": string | null,"started_at": string,"started_by": string | null,"status": string,"template_id": string,"template_version": number,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "chosen_date"?: boolean,"counts_from": string,"ended_at"?: string | null,"ended_by"?: string | null,"ended_why"?: string | null,"facts_from"?: string | null,"id"?: string,"kind": string,"name": string,"organisation_id": string,"reason"?: string | null,"started_at"?: string,"started_by"?: string | null,"status"?: string,"template_id": string,"template_version": number,"worker_id": string
                  }
                  Update: {
                    "chosen_date"?: boolean,"counts_from"?: string,"ended_at"?: string | null,"ended_by"?: string | null,"ended_why"?: string | null,"facts_from"?: string | null,"id"?: string,"kind"?: string,"name"?: string,"organisation_id"?: string,"reason"?: string | null,"started_at"?: string,"started_by"?: string | null,"status"?: string,"template_id"?: string,"template_version"?: number,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_checklists_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_checklists_template_fkey"
      columns: ["organisation_id","template_id"]
isOneToOne: false
      referencedRelation: "checklist_templates"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_checklists_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_consents": {
                  Row: {
                    "accepted_at": string,"channel": string,"created_by": string | null,"id": string,"kind": string,"notice_version": string,"organisation_id": string,"withdrawn_at": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "accepted_at"?: string,"channel"?: string,"created_by"?: string | null,"id"?: string,"kind": string,"notice_version": string,"organisation_id": string,"withdrawn_at"?: string | null,"worker_id": string
                  }
                  Update: {
                    "accepted_at"?: string,"channel"?: string,"created_by"?: string | null,"id"?: string,"kind"?: string,"notice_version"?: string,"organisation_id"?: string,"withdrawn_at"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_consents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_consents_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_cost_splits": {
                  Row: {
                    "created_at": string,"created_by": string,"effective_from": string,"id": string,"organisation_id": string,"parts": NonNullable<Json>,"reason": string,"version": number,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"effective_from": string,"id"?: string,"organisation_id": string,"parts": NonNullable<Json>,"reason": string,"version": number,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"effective_from"?: string,"id"?: string,"organisation_id"?: string,"parts"?: NonNullable<Json>,"reason"?: string,"version"?: number,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_cost_splits_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_cost_splits_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_credentials": {
                  Row: {
                    "auth_user_id": string,"created_at": string,"failed_attempts": number,"held_at": string | null,"id": string,"last_sign_in_at": string | null,"locked_until": string | null,"organisation_id": string,"pin_set_at": string,"privacy_notice_accepted_at": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "auth_user_id": string,"created_at"?: string,"failed_attempts"?: number,"held_at"?: string | null,"id"?: string,"last_sign_in_at"?: string | null,"locked_until"?: string | null,"organisation_id": string,"pin_set_at"?: string,"privacy_notice_accepted_at": string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "auth_user_id"?: string,"created_at"?: string,"failed_attempts"?: number,"held_at"?: string | null,"id"?: string,"last_sign_in_at"?: string | null,"locked_until"?: string | null,"organisation_id"?: string,"pin_set_at"?: string,"privacy_notice_accepted_at"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_credentials_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_credentials_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_data_requests": {
                  Row: {
                    "export_id": string | null,"fulfilled_at": string | null,"fulfilled_by": string | null,"id": string,"organisation_id": string,"requested_at": string,"requested_by": string,"status": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "export_id"?: string | null,"fulfilled_at"?: string | null,"fulfilled_by"?: string | null,"id"?: string,"organisation_id": string,"requested_at"?: string,"requested_by": string,"status"?: string,"worker_id": string
                  }
                  Update: {
                    "export_id"?: string | null,"fulfilled_at"?: string | null,"fulfilled_by"?: string | null,"id"?: string,"organisation_id"?: string,"requested_at"?: string,"requested_by"?: string,"status"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_data_requests_export_fkey"
      columns: ["organisation_id","export_id"]
isOneToOne: false
      referencedRelation: "data_exports"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_data_requests_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_data_requests_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_detail_links": {
                  Row: {
                    "account_name": string | null,"bank_account_digest": string | null,"bank_account_enc": string | null,"bank_account_last4": string | null,"bank_code": string | null,"bank_name": string | null,"check_kind": string,"created_at": string,"created_by": string,"date_of_birth": string | null,"decided_at": string | null,"decided_by": string | null,"delivery": string,"expires_at": string,"failed_checks": number,"home_address": string | null,"id": string,"issued_at": string,"issued_by": string,"next_of_kin_name": string | null,"next_of_kin_phone": string | null,"nhf_opt_in": boolean | null,"nin_enc": string | null,"nin_last4": string | null,"organisation_id": string,"pfa_name": string | null,"rsa_pin_enc": string | null,"rsa_pin_last4": string | null,"sections": (string)[],"status": string,"submitted_at": string | null,"tax_state": string | null,"token_hash": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "account_name"?: string | null,"bank_account_digest"?: string | null,"bank_account_enc"?: string | null,"bank_account_last4"?: string | null,"bank_code"?: string | null,"bank_name"?: string | null,"check_kind": string,"created_at"?: string,"created_by": string,"date_of_birth"?: string | null,"decided_at"?: string | null,"decided_by"?: string | null,"delivery": string,"expires_at"?: string,"failed_checks"?: number,"home_address"?: string | null,"id"?: string,"issued_at"?: string,"issued_by": string,"next_of_kin_name"?: string | null,"next_of_kin_phone"?: string | null,"nhf_opt_in"?: boolean | null,"nin_enc"?: string | null,"nin_last4"?: string | null,"organisation_id": string,"pfa_name"?: string | null,"rsa_pin_enc"?: string | null,"rsa_pin_last4"?: string | null,"sections": (string)[],"status"?: string,"submitted_at"?: string | null,"tax_state"?: string | null,"token_hash": string,"worker_id": string
                  }
                  Update: {
                    "account_name"?: string | null,"bank_account_digest"?: string | null,"bank_account_enc"?: string | null,"bank_account_last4"?: string | null,"bank_code"?: string | null,"bank_name"?: string | null,"check_kind"?: string,"created_at"?: string,"created_by"?: string,"date_of_birth"?: string | null,"decided_at"?: string | null,"decided_by"?: string | null,"delivery"?: string,"expires_at"?: string,"failed_checks"?: number,"home_address"?: string | null,"id"?: string,"issued_at"?: string,"issued_by"?: string,"next_of_kin_name"?: string | null,"next_of_kin_phone"?: string | null,"nhf_opt_in"?: boolean | null,"nin_enc"?: string | null,"nin_last4"?: string | null,"organisation_id"?: string,"pfa_name"?: string | null,"rsa_pin_enc"?: string | null,"rsa_pin_last4"?: string | null,"sections"?: (string)[],"status"?: string,"submitted_at"?: string | null,"tax_state"?: string | null,"token_hash"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_detail_links_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_detail_links_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_document_files": {
                  Row: {
                    "created_at": string,"file_ext": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"file_ext": string,"id": string,"mime_type": string,"organisation_id": string,"sha256": string,"size_bytes": number,"storage_path": string,"uploaded_by": string
                  }
                  Update: {
                    "created_at"?: string,"file_ext"?: string,"id"?: string,"mime_type"?: string,"organisation_id"?: string,"sha256"?: string,"size_bytes"?: number,"storage_path"?: string,"uploaded_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_document_files_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"worker_document_requests": {
                  Row: {
                    "closed_at": string | null,"closed_by": string | null,"created_at": string,"document_id": string | null,"document_type_id": string,"id": string,"inbox_item_id": string,"organisation_id": string,"requested_by": string,"status": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "closed_at"?: string | null,"closed_by"?: string | null,"created_at"?: string,"document_id"?: string | null,"document_type_id": string,"id"?: string,"inbox_item_id": string,"organisation_id": string,"requested_by": string,"status"?: string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "closed_at"?: string | null,"closed_by"?: string | null,"created_at"?: string,"document_id"?: string | null,"document_type_id"?: string,"id"?: string,"inbox_item_id"?: string,"organisation_id"?: string,"requested_by"?: string,"status"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_document_requests_document_fkey"
      columns: ["organisation_id","document_id"]
isOneToOne: false
      referencedRelation: "worker_documents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_document_requests_inbox_item_id_fkey"
      columns: ["inbox_item_id"]
isOneToOne: false
      referencedRelation: "inbox_items"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_document_requests_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_document_requests_type_fkey"
      columns: ["organisation_id","document_type_id"]
isOneToOne: false
      referencedRelation: "document_types"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_document_requests_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_documents": {
                  Row: {
                    "checked_at": string | null,"checked_by": string | null,"created_at": string,"created_by": string,"document_type_id": string,"ended_at": string | null,"ended_by": string | null,"expires_on": string | null,"file_id": string,"id": string,"issued_on": string | null,"moved_from": string | null,"moved_to": string | null,"organisation_id": string,"reason": string | null,"replaced_by": string | null,"replaced_from": string | null,"source": string,"status": string,"updated_at": string,"withdrawn_kind": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "checked_at"?: string | null,"checked_by"?: string | null,"created_at"?: string,"created_by": string,"document_type_id": string,"ended_at"?: string | null,"ended_by"?: string | null,"expires_on"?: string | null,"file_id": string,"id"?: string,"issued_on"?: string | null,"moved_from"?: string | null,"moved_to"?: string | null,"organisation_id": string,"reason"?: string | null,"replaced_by"?: string | null,"replaced_from"?: string | null,"source": string,"status": string,"updated_at"?: string,"withdrawn_kind"?: string | null,"worker_id": string
                  }
                  Update: {
                    "checked_at"?: string | null,"checked_by"?: string | null,"created_at"?: string,"created_by"?: string,"document_type_id"?: string,"ended_at"?: string | null,"ended_by"?: string | null,"expires_on"?: string | null,"file_id"?: string,"id"?: string,"issued_on"?: string | null,"moved_from"?: string | null,"moved_to"?: string | null,"organisation_id"?: string,"reason"?: string | null,"replaced_by"?: string | null,"replaced_from"?: string | null,"source"?: string,"status"?: string,"updated_at"?: string,"withdrawn_kind"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_documents_file_fkey"
      columns: ["organisation_id","file_id"]
isOneToOne: false
      referencedRelation: "worker_document_files"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_documents_moved_from_fkey"
      columns: ["organisation_id","moved_from"]
isOneToOne: false
      referencedRelation: "worker_documents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_documents_moved_to_fkey"
      columns: ["organisation_id","moved_to"]
isOneToOne: false
      referencedRelation: "worker_documents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_documents_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_documents_replaced_fkey"
      columns: ["organisation_id","replaced_by"]
isOneToOne: false
      referencedRelation: "worker_documents"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_documents_type_fkey"
      columns: ["organisation_id","document_type_id"]
isOneToOne: false
      referencedRelation: "document_types"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_documents_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_hmo_enrolments": {
                  Row: {
                    "created_at": string,"ends_on": string | null,"id": string,"member_number_enc": string | null,"member_number_last4": string | null,"organisation_id": string,"plan_id": string,"starts_on": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"ends_on"?: string | null,"id"?: string,"member_number_enc"?: string | null,"member_number_last4"?: string | null,"organisation_id": string,"plan_id": string,"starts_on": string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"ends_on"?: string | null,"id"?: string,"member_number_enc"?: string | null,"member_number_last4"?: string | null,"organisation_id"?: string,"plan_id"?: string,"starts_on"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_hmo_enrolments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_hmo_enrolments_organisation_id_plan_id_fkey"
      columns: ["organisation_id","plan_id"]
isOneToOne: false
      referencedRelation: "hmo_plans"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_hmo_enrolments_organisation_id_worker_id_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_invites": {
                  Row: {
                    "created_at": string,"created_by": string | null,"expires_at": string,"id": string,"organisation_id": string,"revoked_at": string | null,"sent_via": string,"token_hash": string,"used_at": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by"?: string | null,"expires_at"?: string,"id"?: string,"organisation_id": string,"revoked_at"?: string | null,"sent_via": string,"token_hash": string,"used_at"?: string | null,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string | null,"expires_at"?: string,"id"?: string,"organisation_id"?: string,"revoked_at"?: string | null,"sent_via"?: string,"token_hash"?: string,"used_at"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_invites_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_invites_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_lira_choices": {
                  Row: {
                    "created_at": string,"created_by": string,"id": string,"kind": string,"notice_version": string | null,"organisation_id": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"id"?: string,"kind": string,"notice_version"?: string | null,"organisation_id": string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"id"?: string,"kind"?: string,"notice_version"?: string | null,"organisation_id"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_lira_choices_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_lira_choices_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_lira_settings": {
                  Row: {
                    "created_at": string,"daily_cap": number,"enabled": boolean,"id": string,"organisation_id": string,"privacy_version": string | null,"set_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"daily_cap": number,"enabled": boolean,"id"?: string,"organisation_id": string,"privacy_version"?: string | null,"set_by": string
                  }
                  Update: {
                    "created_at"?: string,"daily_cap"?: number,"enabled"?: boolean,"id"?: string,"organisation_id"?: string,"privacy_version"?: string | null,"set_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_lira_settings_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"worker_offboardings": {
                  Row: {
                    "category": string,"created_at": string,"created_by": string | null,"end_date": string,"final_pay_due_on": string,"id": string,"notice_days": number,"notice_ends_on": string,"notice_on": string,"notice_outcome": string,"notice_reason": string | null,"organisation_id": string,"policy_id": string | null,"preset_notice_days": number,"reason": string,"redundancy_confirmed": boolean,"service_months": number,"unworked_notice_days": number,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "category": string,"created_at"?: string,"created_by"?: string | null,"end_date": string,"final_pay_due_on": string,"id"?: string,"notice_days": number,"notice_ends_on": string,"notice_on": string,"notice_outcome": string,"notice_reason"?: string | null,"organisation_id": string,"policy_id"?: string | null,"preset_notice_days": number,"reason": string,"redundancy_confirmed"?: boolean,"service_months": number,"unworked_notice_days": number,"worker_id": string
                  }
                  Update: {
                    "category"?: string,"created_at"?: string,"created_by"?: string | null,"end_date"?: string,"final_pay_due_on"?: string,"id"?: string,"notice_days"?: number,"notice_ends_on"?: string,"notice_on"?: string,"notice_outcome"?: string,"notice_reason"?: string | null,"organisation_id"?: string,"policy_id"?: string | null,"preset_notice_days"?: number,"reason"?: string,"redundancy_confirmed"?: boolean,"service_months"?: number,"unworked_notice_days"?: number,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_offboardings_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_offboardings_policy_fkey"
      columns: ["organisation_id","policy_id"]
isOneToOne: false
      referencedRelation: "offboarding_policies"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_offboardings_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_pay_exclusions": {
                  Row: {
                    "created_at": string,"created_by": string,"effective_from": string,"excluded": boolean,"id": string,"organisation_id": string,"reason": string,"version": number,"weekly": boolean,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"effective_from": string,"excluded": boolean,"id"?: string,"organisation_id": string,"reason": string,"version": number,"weekly"?: boolean,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"effective_from"?: string,"excluded"?: boolean,"id"?: string,"organisation_id"?: string,"reason"?: string,"version"?: number,"weekly"?: boolean,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_pay_exclusions_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_pay_exclusions_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_pay_settlements": {
                  Row: {
                    "created_at": string,"created_by": string,"days": (string)[] | null,"id": string,"organisation_id": string,"reason": string,"run_id": string | null,"undoes": string | null,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"created_by": string,"days"?: (string)[] | null,"id"?: string,"organisation_id": string,"reason": string,"run_id"?: string | null,"undoes"?: string | null,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"created_by"?: string,"days"?: (string)[] | null,"id"?: string,"organisation_id"?: string,"reason"?: string,"run_id"?: string | null,"undoes"?: string | null,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_pay_settlements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_pay_settlements_run_fkey"
      columns: ["organisation_id","run_id"]
isOneToOne: false
      referencedRelation: "payroll_runs"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_pay_settlements_undoes_fkey"
      columns: ["organisation_id","undoes"]
isOneToOne: true
      referencedRelation: "worker_pay_settlements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_pay_settlements_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_probations": {
                  Row: {
                    "created_at": string,"ends_on": string,"id": string,"months": number,"organisation_id": string,"policy_id": string,"starts_on": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"ends_on": string,"id"?: string,"months": number,"organisation_id": string,"policy_id": string,"starts_on": string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "created_at"?: string,"ends_on"?: string,"id"?: string,"months"?: number,"organisation_id"?: string,"policy_id"?: string,"starts_on"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_probations_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_probations_policy_fkey"
      columns: ["organisation_id","policy_id"]
isOneToOne: false
      referencedRelation: "probation_policies"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_probations_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_rotations": {
                  Row: {
                    "anchor_date": string,"created_at": string,"created_by": string | null,"effective_from": string,"effective_to": string | null,"id": string,"night_post_id": string | null,"organisation_id": string,"pattern_id": string,"post_id": string,"updated_at": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "anchor_date": string,"created_at"?: string,"created_by"?: string | null,"effective_from": string,"effective_to"?: string | null,"id"?: string,"night_post_id"?: string | null,"organisation_id": string,"pattern_id": string,"post_id": string,"updated_at"?: string,"worker_id": string
                  }
                  Update: {
                    "anchor_date"?: string,"created_at"?: string,"created_by"?: string | null,"effective_from"?: string,"effective_to"?: string | null,"id"?: string,"night_post_id"?: string | null,"organisation_id"?: string,"pattern_id"?: string,"post_id"?: string,"updated_at"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_rotations_night_post_fkey"
      columns: ["organisation_id","night_post_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_rotations_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_rotations_pattern_fkey"
      columns: ["organisation_id","pattern_id"]
isOneToOne: false
      referencedRelation: "rotation_patterns"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_rotations_post_fkey"
      columns: ["organisation_id","post_id"]
isOneToOne: false
      referencedRelation: "posts"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_rotations_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"worker_set_off_agreement_voids": {
                  Row: {
                    "agreement_id": string,"created_at": string,"id": string,"organisation_id": string,"reason": string,"voided_by": string
                  }
                  ComputedFields: never
                  Insert: {
                    "agreement_id": string,"created_at"?: string,"id"?: string,"organisation_id": string,"reason": string,"voided_by": string
                  }
                  Update: {
                    "agreement_id"?: string,"created_at"?: string,"id"?: string,"organisation_id"?: string,"reason"?: string,"voided_by"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_set_off_agreement_voids_agreement_fkey"
      columns: ["organisation_id","agreement_id"]
isOneToOne: false
      referencedRelation: "worker_set_off_agreements"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_set_off_agreement_voids_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                },"worker_set_off_agreements": {
                  Row: {
                    "amount_kobo": number | null,"attested_by": string,"created_at": string,"description": string,"file_id": string | null,"id": string,"kind": string,"late_reason": string | null,"organisation_id": string,"series_id": string | null,"signed_on": string,"worker_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_kobo"?: number | null,"attested_by": string,"created_at"?: string,"description": string,"file_id"?: string | null,"id"?: string,"kind": string,"late_reason"?: string | null,"organisation_id": string,"series_id"?: string | null,"signed_on": string,"worker_id": string
                  }
                  Update: {
                    "amount_kobo"?: number | null,"attested_by"?: string,"created_at"?: string,"description"?: string,"file_id"?: string | null,"id"?: string,"kind"?: string,"late_reason"?: string | null,"organisation_id"?: string,"series_id"?: string | null,"signed_on"?: string,"worker_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "worker_set_off_agreements_file_fkey"
      columns: ["organisation_id","file_id"]
isOneToOne: false
      referencedRelation: "set_off_agreement_files"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "worker_set_off_agreements_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "worker_set_off_agreements_worker_fkey"
      columns: ["organisation_id","worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    }
                  ]
                },"workers": {
                  Row: {
                    "account_name": string | null,"annual_rent_declared_kobo": number | null,"bank_account_enc": string | null,"bank_account_last4": string | null,"bank_checked_at": string | null,"bank_checked_by": string | null,"bank_checked_code": string | null,"bank_checked_name": string | null,"bank_checked_source": string | null,"bank_code": string | null,"bank_name": string | null,"category": Database["public"]['Enums']["worker_category"] | null,"created_at": string,"created_by": string | null,"currency": string,"date_of_birth": string | null,"department_id": string | null,"email": string | null,"employment_type": Database["public"]['Enums']["employment_type"],"end_date": string | null,"first_name": string,"home_address": string | null,"id": string,"job_title": string | null,"last_name": string,"line_manager_membership_id": string | null,"line_manager_worker_id": string | null,"needs_pay_details": boolean,"next_of_kin_name": string | null,"next_of_kin_phone": string | null,"nhf_opt_in": boolean,"nin_enc": string | null,"organisation_id": string,"pfa_name": string | null,"phone": string | null,"rent_declared_at": string | null,"rent_declared_by": string | null,"rsa_pin_enc": string | null,"rsa_pin_last4": string | null,"staff_id": string,"start_date": string,"status": Database["public"]['Enums']["worker_status"],"supervisor_clock_in": boolean,"tax_state": string | null,"tin": string | null,"updated_at": string,"usual_work_days": (number)[] | null
                  }
                  ComputedFields: never
                  Insert: {
                    "account_name"?: string | null,"annual_rent_declared_kobo"?: number | null,"bank_account_enc"?: string | null,"bank_account_last4"?: string | null,"bank_checked_at"?: string | null,"bank_checked_by"?: string | null,"bank_checked_code"?: string | null,"bank_checked_name"?: string | null,"bank_checked_source"?: string | null,"bank_code"?: string | null,"bank_name"?: string | null,"category"?: Database["public"]['Enums']["worker_category"] | null,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"date_of_birth"?: string | null,"department_id"?: string | null,"email"?: string | null,"employment_type": Database["public"]['Enums']["employment_type"],"end_date"?: string | null,"first_name": string,"home_address"?: string | null,"id"?: string,"job_title"?: string | null,"last_name": string,"line_manager_membership_id"?: string | null,"line_manager_worker_id"?: string | null,"needs_pay_details"?: boolean,"next_of_kin_name"?: string | null,"next_of_kin_phone"?: string | null,"nhf_opt_in"?: boolean,"nin_enc"?: string | null,"organisation_id": string,"pfa_name"?: string | null,"phone"?: string | null,"rent_declared_at"?: string | null,"rent_declared_by"?: string | null,"rsa_pin_enc"?: string | null,"rsa_pin_last4"?: string | null,"staff_id": string,"start_date": string,"status"?: Database["public"]['Enums']["worker_status"],"supervisor_clock_in"?: boolean,"tax_state"?: string | null,"tin"?: string | null,"updated_at"?: string,"usual_work_days"?: (number)[] | null
                  }
                  Update: {
                    "account_name"?: string | null,"annual_rent_declared_kobo"?: number | null,"bank_account_enc"?: string | null,"bank_account_last4"?: string | null,"bank_checked_at"?: string | null,"bank_checked_by"?: string | null,"bank_checked_code"?: string | null,"bank_checked_name"?: string | null,"bank_checked_source"?: string | null,"bank_code"?: string | null,"bank_name"?: string | null,"category"?: Database["public"]['Enums']["worker_category"] | null,"created_at"?: string,"created_by"?: string | null,"currency"?: string,"date_of_birth"?: string | null,"department_id"?: string | null,"email"?: string | null,"employment_type"?: Database["public"]['Enums']["employment_type"],"end_date"?: string | null,"first_name"?: string,"home_address"?: string | null,"id"?: string,"job_title"?: string | null,"last_name"?: string,"line_manager_membership_id"?: string | null,"line_manager_worker_id"?: string | null,"needs_pay_details"?: boolean,"next_of_kin_name"?: string | null,"next_of_kin_phone"?: string | null,"nhf_opt_in"?: boolean,"nin_enc"?: string | null,"organisation_id"?: string,"pfa_name"?: string | null,"phone"?: string | null,"rent_declared_at"?: string | null,"rent_declared_by"?: string | null,"rsa_pin_enc"?: string | null,"rsa_pin_last4"?: string | null,"staff_id"?: string,"start_date"?: string,"status"?: Database["public"]['Enums']["worker_status"],"supervisor_clock_in"?: boolean,"tax_state"?: string | null,"tin"?: string | null,"updated_at"?: string,"usual_work_days"?: (number)[] | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "workers_department_fkey"
      columns: ["organisation_id","department_id"]
isOneToOne: false
      referencedRelation: "departments"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "workers_line_manager_membership_fkey"
      columns: ["organisation_id","line_manager_membership_id"]
isOneToOne: false
      referencedRelation: "memberships"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "workers_line_manager_worker_fkey"
      columns: ["organisation_id","line_manager_worker_id"]
isOneToOne: false
      referencedRelation: "workers"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "workers_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Views: {
            "invoice_balances": {
                  Row: {
                    "cash_paid_kobo": number | null,"client_deducts_wht": string | null,"client_id": string | null,"client_withholds_vat": boolean | null,"credited_kobo": number | null,"currency": string | null,"due_date": string | null,"expected_vat_withheld_kobo": number | null,"expected_wht_kobo": number | null,"invoice_id": string | null,"issue_date": string | null,"number": string | null,"number_value": number | null,"organisation_id": string | null,"outstanding_kobo": number | null,"paid_kobo": number | null,"released_kobo": number | null,"total_kobo": number | null,"vat_withheld_kobo": number | null,"wht_recorded_kobo": number | null
                  }
                  ComputedFields: never
                  Relationships: [
                    
                  ]
                },"payment_facts": {
                  Row: {
                    "amount_kobo": number,"cash_checked": boolean | null,"client_id": string,"confirmation": string,"confirmed_by": string | null,"created_at": string,"currency": string,"id": string,"link_note": string | null,"method": string | null,"organisation_id": string,"paid_on": string,"reason": string | null,"reversed": boolean | null,"rule_version": string | null,"seen": boolean | null,"source": string,"statement_line_id": string | null,"value_date": string | null
                  }
                  ComputedFields: never
                  Relationships: [
                    {
      foreignKeyName: "payments_client_fkey"
      columns: ["organisation_id","client_id"]
isOneToOne: false
      referencedRelation: "clients"
      referencedColumns: ["organisation_id","id"]
    },{
      foreignKeyName: "payments_organisation_id_fkey"
      columns: ["organisation_id"]
isOneToOne: false
      referencedRelation: "organisations"
      referencedColumns: ["id"]
    }
                  ]
                }
          }
          Functions: {
            "accept_customer_dpa":
{ Args: { "p_organisation_id": string,"p_version": string }; Returns: Json
                           },
"accept_manager_clock_link":
{ Args: { "p_link_id": string }; Returns: Json
                           },
"accept_membership_invite":
{ Args: { "p_token": string }; Returns: string
                           },
"accept_project_review_by_link":
{ Args: { "p_token_hash": string,"p_token_id": string }; Returns: Json
                           },
"accept_worker_consent":
{ Args: { "p_kind": string,"p_notice_version": string,"p_organisation_id": string }; Returns: string
                           },
"accept_worker_invite":
{ Args: { "p_auth_user_id": string,"p_pin_hash": string,"p_token": string }; Returns: {
              "organisation_id": string,"pin_reset": boolean,"worker_id": string
            }[]
                           },
"acknowledge_payroll_anomalies":
{ Args: { "p_anomaly_ids": (string)[],"p_organisation_id": string,"p_run_id": string }; Returns: number
                           },
"acknowledge_payroll_anomaly_batch":
{ Args: { "p_anomaly_ids": (string)[],"p_note"?: string,"p_organisation_id": string,"p_run_id": string }; Returns: number
                           },
"activate_contract":
{ Args: { "p_contract_id": string,"p_go_live_date"?: string,"p_organisation_id": string,"p_send_welcome"?: boolean }; Returns: Json
                           },
"add_contract_site":
{ Args: { "p_contract_id": string,"p_note"?: string,"p_organisation_id": string,"p_site_id": string }; Returns: Json
                           },
"add_contractor_payment":
{ Args: { "p_contractor_id": string,"p_description": string,"p_gross_kobo": number,"p_new_id": string,"p_organisation_id": string,"p_pay_on": string,"p_service": string,"p_vat_kobo": number }; Returns: Json
                           },
"add_final_pay_item":
{ Args: { "p_amount_kobo": string,"p_change_reason"?: string,"p_computed_kobo"?: string,"p_days"?: number,"p_exempt_kobo"?: string,"p_further_reason"?: string,"p_item_type": string,"p_organisation_id": string,"p_part_of_settlement"?: boolean,"p_reason": string,"p_run_id": string,"p_worker_id": string }; Returns: string
                           },
"add_final_set_off":
{ Args: { "p_agreement_id": string,"p_amount_kobo": string,"p_label": string,"p_organisation_id": string,"p_reason": string,"p_run_id": string,"p_series_id": string,"p_worker_id": string }; Returns: string
                           },
"add_incident_note":
{ Args: { "p_body": string,"p_incident_id": string,"p_kind": string,"p_new_kind_id": string,"p_new_severity": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"add_job_applicant":
{ Args: { "p_email"?: string,"p_first_name": string,"p_last_name": string,"p_opening_id": string,"p_organisation_id": string,"p_phone"?: string,"p_summary"?: string }; Returns: string
                           },
"add_job_applicant_note":
{ Args: { "p_applicant_id": string,"p_body": string,"p_organisation_id": string }; Returns: undefined
                           },
"add_leave_entitlement_version":
{ Args: { "p_carry_over_cap_days"?: number,"p_days_per_year": number,"p_dry_run"?: boolean,"p_from": string,"p_leave_type_id": string,"p_organisation_id": string,"p_pay_min_service_months"?: number,"p_pay_percent": number }; Returns: Json
                           },
"add_office_post":
{ Args: { "p_count": number,"p_days": (number)[],"p_end": string,"p_from": string,"p_name": string,"p_note"?: string,"p_organisation_id": string,"p_site_id": string,"p_start": string }; Returns: Json
                           },
"add_pay_grade":
{ Args: { "p_name": string,"p_organisation_id": string }; Returns: string
                           },
"add_pay_grade_step":
{ Args: { "p_from": string,"p_grade_id": string,"p_organisation_id": string,"p_rate": Json,"p_step": number }; Returns: string
                           },
"add_pay_item":
{ Args: { "p_name": string,"p_organisation_id": string,"p_pensionable": boolean }; Returns: string
                           },
"add_pay_rate":
{ Args: { "p_organisation_id": string,"p_rate": Json,"p_worker_id": string }; Returns: string
                           },
"add_payroll_adjustment":
{ Args: { "p_amount_kobo": string,"p_deduction_basis"?: string,"p_instalments": number,"p_kind": string,"p_label": string,"p_organisation_id": string,"p_pensionable": boolean,"p_reason": string,"p_regular"?: boolean,"p_run_id": string,"p_taxable": boolean,"p_worker_id": string }; Returns: string
                           },
"add_payroll_correction":
{ Args: { "p_amount_kobo": string,"p_kind": string,"p_label": string,"p_organisation_id": string,"p_payslip_id": string,"p_pensionable": boolean,"p_reason": string,"p_repeat"?: boolean,"p_run_id": string }; Returns: string
                           },
"add_post":
{ Args: { "p_add_site"?: boolean,"p_band": string,"p_contract_id": string,"p_count": number,"p_days": (number)[],"p_end": string,"p_from": string,"p_note"?: string,"p_organisation_id": string,"p_post_name": string,"p_role": string,"p_site_id": string,"p_start": string,"p_unit": string }; Returns: Json
                           },
"add_project_stage":
{ Args: { "p_amount_kobo"?: string,"p_name": string,"p_organisation_id": string,"p_project_id": string,"p_service_type"?: string }; Returns: Json
                           },
"add_public_holiday":
{ Args: { "p_date": string,"p_name": string,"p_organisation_id": string }; Returns: string
                           },
"add_rate_card_version":
{ Args: { "p_contract_id": string,"p_effective_from": string,"p_lines": Json,"p_note"?: string,"p_organisation_id": string }; Returns: string
                           },
"add_review_people":
{ Args: { "p_audience": string,"p_group_id"?: string,"p_organisation_id": string,"p_round_id": string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"add_set_off_agreement":
{ Args: { "p_amount_kobo"?: string,"p_description": string,"p_kind": string,"p_late_reason"?: string,"p_organisation_id": string,"p_series_id"?: string,"p_signed_on": string,"p_worker_id": string }; Returns: string
                           },
"add_supplier":
{ Args: { "p_kind": string,"p_name": string,"p_new_id": string,"p_organisation_id": string,"p_residence_state"?: string,"p_resident": boolean,"p_tin"?: string }; Returns: string
                           },
"add_supplier_bill":
{ Args: { "p_amount_kobo": number,"p_category": string,"p_description"?: string,"p_due_date": string,"p_file_id"?: string,"p_invoice_date": string,"p_invoice_number": string,"p_new_id": string,"p_organisation_id": string,"p_purchase_request_id"?: string,"p_supplier_id": string,"p_tax_reason"?: string,"p_vat_claimable"?: boolean,"p_vat_kobo": number,"p_wht_kobo"?: number }; Returns: Json
                           },
"add_supplier_upload":
{ Args: { "p_columns": Json,"p_organisation_id": string,"p_rows": Json }; Returns: Json
                           },
"add_tablet":
{ Args: { "p_code_hash": string,"p_name": string,"p_organisation_id": string,"p_site_id": string }; Returns: string
                           },
"add_tax_rule_set_version":
{ Args: { "p_dry_run"?: boolean,"p_effective_from": string,"p_name": string,"p_organisation_id": string,"p_policy": Json,"p_reason": string,"p_rules": Json,"p_source_label"?: string }; Returns: Json
                           },
"add_timesheet_clock_times":
{ Args: { "p_in_at": string,"p_line_id": string,"p_organisation_id": string,"p_out_at": string,"p_reason": string }; Returns: Json
                           },
"add_timesheet_correction":
{ Args: { "p_corrected_at"?: string,"p_kind": string,"p_line_id": string,"p_minutes"?: number,"p_organisation_id": string,"p_ot_minutes"?: number,"p_punch_id"?: string,"p_reason": string }; Returns: Json
                           },
"add_vat_rate_version":
{ Args: { "p_dry_run"?: boolean,"p_effective_from": string,"p_organisation_id": string,"p_rate_bps": number,"p_reason": string }; Returns: Json
                           },
"add_worker_certificate":
{ Args: { "p_certificate_id": string,"p_certificate_type_id": string,"p_expires_on": string,"p_file_id": string,"p_issued_on": string,"p_number_enc": string,"p_number_last4": string,"p_organisation_id": string,"p_worker_id": string }; Returns: string
                           },
"add_worker_document":
{ Args: { "p_expires_on"?: string,"p_file_id": string,"p_issued_on"?: string,"p_organisation_id": string,"p_own"?: boolean,"p_replaces"?: string,"p_type_id": string,"p_worker_id": string }; Returns: string
                           },
"adjust_leave_balance":
{ Args: { "p_days": number,"p_leave_type_id": string,"p_organisation_id": string,"p_reason": string,"p_worker_id": string,"p_year": number }; Returns: Json
                           },
"agree_contract_rates":
{ Args: { "p_contract_id": string,"p_expected": string,"p_organisation_id": string,"p_versions": Json,"p_write_off_reason"?: string }; Returns: Json
                           },
"allocate_payment":
{ Args: { "p_allocations": Json,"p_credit_kept_kobo": string,"p_organisation_id": string,"p_payment_id": string,"p_reason"?: string }; Returns: string
                           },
"answer_equipment":
{ Args: { "p_movement_id": string,"p_note"?: string,"p_organisation_id": string,"p_received": boolean,"p_wrong_reason"?: string }; Returns: undefined
                           },
"answer_leave_days":
{ Args: { "p_days": (string)[],"p_dry_run"?: boolean,"p_no_approver_known"?: boolean,"p_organisation_id": string,"p_reason"?: string,"p_request_id": string,"p_run_id"?: string,"p_working"?: (string)[] }; Returns: Json
                           },
"answer_offer":
{ Args: { "p_address": string,"p_agreed"?: boolean,"p_answer": string,"p_body_sha256"?: string,"p_email": string,"p_link_id": string,"p_pdf_sha256"?: string,"p_reason"?: string,"p_token_hash": string,"p_typed_name"?: string }; Returns: string
                           },
"answer_shift_swap":
{ Args: { "p_accept": boolean,"p_claim_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"applicant_page_notice":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"apply_client_credit":
{ Args: { "p_amount_kobo": string,"p_client_id": string,"p_invoice_id": string,"p_organisation_id": string,"p_reason"?: string }; Returns: string
                           },
"apply_due_bank_detail_changes":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"apply_due_org_bank_accounts":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"apply_leave_preset":
{ Args: { "p_dry_run"?: boolean,"p_from"?: string,"p_organisation_id": string,"p_preset": string }; Returns: Json
                           },
"apply_project_template":
{ Args: { "p_organisation_id": string,"p_plan": Json,"p_project_id": string }; Returns: Json
                           },
"apply_subscription_cancel":
{ Args: { "p_expected_start": string,"p_organisation_id": string,"p_today": string }; Returns: boolean
                           },
"apply_worker_details":
{ Args: { "p_bank_account_digest"?: string,"p_bank_account_enc"?: string,"p_bank_lookup_id"?: string,"p_link_id": string,"p_name_check"?: string,"p_name_check_reason"?: string,"p_nin_enc"?: string,"p_organisation_id": string,"p_rsa_pin_enc"?: string,"p_skip_bank"?: boolean }; Returns: {
              "applied_worker_id": string,"bank_pending": boolean
            }[]
                           },
"approval_extra_setup":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"approvals_barred":
{ Args: { "p_ids": (string)[],"p_kind": string,"p_organisation_id": string }; Returns: string[]
                           },
"approve_clean_timesheet_lines":
{ Args: { "p_dry_run"?: boolean,"p_line_ids": (string)[],"p_organisation_id": string,"p_run_id"?: string,"p_strict"?: boolean }; Returns: Json
                           },
"approve_payroll_reversal":
{ Args: { "p_not_uploaded"?: boolean,"p_organisation_id": string,"p_run_id": string }; Returns: string
                           },
"approve_payroll_reversal_own_pay":
{ Args: { "p_not_uploaded"?: boolean,"p_organisation_id": string,"p_run_id": string }; Returns: string
                           },
"approve_payroll_run":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: string
                           },
"approve_payroll_run_own_pay":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: string
                           },
"approve_self_onboarding":
{ Args: { "p_bank_account_enc"?: string,"p_invite_id": string,"p_nhf_enc"?: string,"p_nhf_id"?: string,"p_organisation_id": string,"p_pay_rate"?: Json,"p_worker"?: Json }; Returns: {
              "membership_id": string,"worker_id": string
            }[]
                           },
"approve_timesheet_line":
{ Args: { "p_line_id": string,"p_organisation_id": string,"p_reason"?: string }; Returns: Json
                           },
"archive_checklist_template":
{ Args: { "p_archive": boolean,"p_organisation_id": string,"p_template_id": string }; Returns: undefined
                           },
"archive_custom_role":
{ Args: { "p_custom_role_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"archive_document_type":
{ Args: { "p_archive": boolean,"p_organisation_id": string,"p_type_id": string }; Returns: undefined
                           },
"archive_equipment_kind":
{ Args: { "p_archive": boolean,"p_kind_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"archive_letter_template":
{ Args: { "p_archive": boolean,"p_organisation_id": string,"p_template_id": string }; Returns: undefined
                           },
"archive_review_form":
{ Args: { "p_form_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"arm_offer_link":
{ Args: { "p_link_id": string,"p_platform_cap": number,"p_token_hash": string }; Returns: Json
                           },
"ask_offer_link":
{ Args: { "p_offer_id": string,"p_organisation_id": string }; Returns: string
                           },
"assign_pay_grade":
{ Args: { "p_from": string,"p_grade_id": string,"p_organisation_id": string,"p_step": number,"p_worker_id": string }; Returns: undefined
                           },
"assign_training":
{ Args: { "p_course_id": string,"p_due_on"?: string,"p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"assign_worker_to_shift":
{ Args: { "p_organisation_id": string,"p_post_id": string,"p_shift_date": string,"p_worker_id": string }; Returns: Json
                           },
"attach_crew_photo":
{ Args: { "p_actor": string,"p_batch_id": string,"p_path": string }; Returns: undefined
                           },
"attach_incident_photo":
{ Args: { "p_ext": string,"p_incident_id": string,"p_organisation_id": string,"p_position": number }; Returns: string
                           },
"attach_punch_selfie":
{ Args: { "p_actor": string,"p_path": string,"p_punch_id": string }; Returns: undefined
                           },
"attendance_board":
{ Args: { "p_organisation_id": string }; Returns: {
              "assignment_id": string,"board_at": string,"by_supervisor": boolean,"ends_at": string,"first_in_at": string,"last_punch_at": string,"last_punch_kind": string,"late_grace_minutes": number,"late_minutes": number,"no_show_after_minutes": number,"phone": string,"phone_last4": string,"post_id": string,"post_name": string,"published": boolean,"punch_flags": (string)[],"shift_date": string,"site_id": string,"site_last_sync_at": string,"site_late_syncs": number,"site_name": string,"staff_id": string,"starts_at": string,"status": string,"time_zone": string,"worker_id": string,"worker_name": string
            }[]
                           },
"attendance_off_people":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "from_date": string,"to_date": string,"worker_id": string
            }[]
                           },
"auto_confirm_payments":
{ Args: { "p_import_id": string,"p_organisation_id": string }; Returns: Json
                           },
"auto_match_payout_debits":
{ Args: { "p_import_id": string,"p_organisation_id": string }; Returns: Json
                           },
"bank_verification_as_of":
{ Args: { "p_account_id": string,"p_at": string,"p_organisation_id": string }; Returns: {
              "business_type": string,"document_match": string,"lookup_source": string,"lookup_status": string,"verification_id": string,"verified_at": string
            }[]
                           },
"bank_verification_cancel_token_lookup":
{ Args: { "p_token_id": string }; Returns: {
              "account_last4": string,"bank_name": string,"decision_id": string,"expires_at": string,"hold_ends_at": string,"on_hold": boolean,"organisation_name": string,"token_hash": string,"used_at": string
            }[]
                           },
"bank_verification_required_from":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"bank_verification_send_check":
{ Args: { "p_account_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"bank_verification_solo_notices_due":
{ Args: Record<PropertyKey, never>; Returns: {
              "account_last4": string,"bank_name": string,"decided_by": string,"decision": string,"decision_id": string,"hold_ends_at": string,"organisation_id": string,"organisation_name": string,"verification_id": string
            }[]
                           },
"bank_verification_solo_reminders_due":
{ Args: Record<PropertyKey, never>; Returns: {
              "account_last4": string,"bank_name": string,"decision": string,"decision_id": string,"hold_ends_at": string,"organisation_id": string,"organisation_name": string,"verification_id": string
            }[]
                           },
"bank_verification_solo_status":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"begin_bank_account_lookup":
{ Args: { "p_bank_account_digest": string,"p_bank_account_last4": string,"p_bank_code": string,"p_client_ip"?: string,"p_organisation_id": string,"p_purpose": Database["public"]['Enums']["bank_lookup_purpose"],"p_user_id": string,"p_worker_id": string }; Returns: string
                           },
"begin_change_history_download":
{ Args: { "p_filters": Json,"p_organisation_id": string }; Returns: undefined
                           },
"begin_data_export":
{ Args: { "p_kind": string,"p_organisation_id": string,"p_with_files"?: boolean,"p_worker_id"?: string }; Returns: string
                           },
"begin_data_export_part":
{ Args: { "p_organisation_id": string,"p_part": string }; Returns: string
                           },
"begin_profile_photo":
{ Args: { "p_file_ext": string,"p_organisation_id": string,"p_version": string }; Returns: {
              "photo_id": string,"storage_path": string
            }[]
                           },
"begin_punch_selfie_upload":
{ Args: { "p_actor": string,"p_punch_id": string }; Returns: undefined
                           },
"begin_subscription_checkout":
{ Args: { "p_created_by": string,"p_invoice_id": string,"p_organisation_id": string,"p_payment_reference": string,"p_provider_env": string }; Returns: {
              "amount_kobo": number,
"created_at": string,
"created_by": string,
"currency": string,
"id": string,
"invoice_id": string,
"organisation_id": string,
"payment_reference": string,
"provider_env": string
            }
                          SetofOptions: {
        from: "*"
        to: "subscription_checkouts"
        isOneToOne: true
        isSetofReturn: false
      } },
"bill_purchase_requests":
{ Args: { "p_organisation_id": string }; Returns: {
              "amount_kobo": number,"id": string,"title": string
            }[]
                           },
"billable_milestone_inputs":
{ Args: { "p_contract_id"?: string,"p_invoice_id"?: string,"p_organisation_id": string,"p_up_to"?: string }; Returns: Json
                           },
"billing_waiting":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"branch_assign_shift":
{ Args: { "p_organisation_id": string,"p_post_id": string,"p_shift_date": string,"p_worker_id": string }; Returns: Json
                           },
"branch_decide_hours":
{ Args: { "p_decision": string,"p_line_id": string,"p_organisation_id": string,"p_reason"?: string }; Returns: Json
                           },
"branch_decide_leave":
{ Args: { "p_decision": string,"p_note"?: string,"p_organisation_id": string,"p_request_id": string }; Returns: Json
                           },
"branch_hours":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: Json
                           },
"branch_leave":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"branch_leave_deciders":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: {
              "email": string,"user_id": string
            }[]
                           },
"branch_places":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"branch_publish_rota":
{ Args: { "p_dry_run"?: boolean,"p_organisation_id": string,"p_site_id": string,"p_week_start": string }; Returns: Json
                           },
"branch_remove_shift":
{ Args: { "p_assignment_id": string,"p_organisation_id": string }; Returns: Json
                           },
"branch_rota":
{ Args: { "p_organisation_id": string,"p_site_id": string,"p_week_start": string }; Returns: Json
                           },
"branch_staff":
{ Args: { "p_organisation_id": string,"p_worker_id"?: string }; Returns: {
              "category": Database["public"]['Enums']["worker_category"],"department_name": string,"email": string,"employment_type": Database["public"]['Enums']["employment_type"],"first_name": string,"id": string,"job_title": string,"last_name": string,"phone": string,"places": (string)[],"staff_id": string,"start_date": string,"status": Database["public"]['Enums']["worker_status"]
            }[]
                           },
"branch_today":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"bulk_adjust_timesheet_lines":
{ Args: { "p_approve"?: boolean,"p_clock_in"?: string,"p_clock_out"?: string,"p_dry_run"?: boolean,"p_line_ids": (string)[],"p_minutes"?: number,"p_mode": string,"p_organisation_id": string,"p_ot_minutes"?: number,"p_reason": string,"p_run_id"?: string }; Returns: Json
                           },
"bulk_approve_leave":
{ Args: { "p_dry_run"?: boolean,"p_organisation_id": string,"p_request_ids": (string)[] }; Returns: Json
                           },
"bulk_cancel_worker_invites":
{ Args: { "p_dry_run"?: boolean,"p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"bulk_end_employment":
{ Args: { "p_end_date": string,"p_organisation_id": string,"p_reason": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"bulk_end_employment_preview":
{ Args: { "p_end_date": string,"p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"bulk_map_workers":
{ Args: { "p_dry_run"?: boolean,"p_mode"?: string,"p_organisation_id": string,"p_project_ids"?: (string)[],"p_site_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"bulk_reopen_timesheet_lines":
{ Args: { "p_dry_run"?: boolean,"p_line_ids": (string)[],"p_organisation_id": string,"p_pins"?: Json,"p_reason": string,"p_run_id"?: string }; Returns: Json
                           },
"bulk_resend_worker_invites":
{ Args: { "p_dry_run"?: boolean,"p_global_cap"?: number,"p_org_cap"?: number,"p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"bulk_set_department":
{ Args: { "p_department_id": string,"p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"bulk_set_line_manager":
{ Args: { "p_line_manager_membership_id"?: string,"p_line_manager_worker_id"?: string,"p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"cancel_bank_verification_by_token":
{ Args: { "p_token_hash": string,"p_token_id": string }; Returns: string
                           },
"cancel_expense_claim":
{ Args: { "p_claim_id": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"cancel_import_batch":
{ Args: { "p_batch_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"cancel_job":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_work_unit_id": string }; Returns: Json
                           },
"cancel_leave_request":
{ Args: { "p_organisation_id": string,"p_reason"?: string,"p_request_id": string }; Returns: Json
                           },
"cancel_manager_clock_link":
{ Args: { "p_link_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"cancel_office_requirement_change":
{ Args: { "p_note"?: string,"p_organisation_id": string,"p_requirement_id": string }; Returns: Json
                           },
"cancel_pay_rate":
{ Args: { "p_organisation_id": string,"p_pay_rate_id": string }; Returns: undefined
                           },
"cancel_post_requirement_change":
{ Args: { "p_note"?: string,"p_organisation_id": string,"p_requirement_id": string }; Returns: Json
                           },
"cancel_rate_card_version":
{ Args: { "p_organisation_id": string,"p_rate_card_id": string }; Returns: undefined
                           },
"cancel_self_onboarding_invite":
{ Args: { "p_invite_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"cancel_solo_bank_change_by_token":
{ Args: { "p_token_hash": string,"p_token_id": string }; Returns: string
                           },
"cancel_subscription":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"cancel_supplier_bill":
{ Args: { "p_bill_id": string,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"cancel_worker_details_link":
{ Args: { "p_link_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"cancel_worker_document_request":
{ Args: { "p_organisation_id": string,"p_request_id": string }; Returns: undefined
                           },
"carry_payroll_instalment":
{ Args: { "p_organisation_id": string,"p_run_id": string,"p_series_id": string }; Returns: string
                           },
"certificate_digest_counts":
{ Args: Record<PropertyKey, never>; Returns: {
              "entering": number,"expired": number,"expired_today": number,"expiring": number,"organisation_id": string,"today": string,"waiting": number,"waiting_new": number
            }[]
                           },
"certificate_readable_workers":
{ Args: { "p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: string[]
                           },
"change_client_pay_way":
{ Args: { "p_contract_id": string,"p_organisation_id": string,"p_type": string,"p_unit": string }; Returns: Json
                           },
"change_history":
{ Args: { "p_actor_id"?: string,"p_background"?: boolean,"p_before_at"?: string,"p_before_id"?: string,"p_channel"?: string,"p_from": string,"p_kind"?: string,"p_limit"?: number,"p_organisation_id": string,"p_to": string,"p_worker_id"?: string }; Returns: {
              "action": string,"actor_id": string,"after": Json,"at": string,"before": Json,"channel": string,"entity": string,"entity_id": string,"id": string,"reason": string
            }[]
                           },
"change_history_managers":
{ Args: { "p_organisation_id": string }; Returns: {
              "full_name": string,"left_company": boolean,"user_id": string
            }[]
                           },
"change_history_people":
{ Args: { "p_organisation_id": string,"p_user_ids": (string)[] }; Returns: {
              "full_name": string,"support": boolean,"user_id": string
            }[]
                           },
"change_member_role":
{ Args: { "p_custom_role_id"?: string,"p_membership_id": string,"p_organisation_id": string,"p_role": Database["public"]['Enums']["membership_role"] }; Returns: {
              "member_email": string,"member_name": string,"member_user_id": string,"new_role": Database["public"]['Enums']["membership_role"],"old_role": Database["public"]['Enums']["membership_role"]
            }[]
                           },
"change_office_post_requirement":
{ Args: { "p_count": number,"p_days": (number)[],"p_end": string,"p_from": string,"p_note"?: string,"p_organisation_id": string,"p_post_id": string,"p_start": string }; Returns: Json
                           },
"change_post_requirement":
{ Args: { "p_count": number,"p_days": (number)[],"p_end": string,"p_from": string,"p_note"?: string,"p_organisation_id": string,"p_post_id": string,"p_start": string }; Returns: Json
                           },
"chat_add_members":
{ Args: { "p_conversation_id": string,"p_organisation_id": string,"p_user_ids": (string)[] }; Returns: number
                           },
"chat_contacts":
{ Args: { "p_after_name"?: string,"p_after_user"?: string,"p_limit"?: number,"p_organisation_id": string,"p_search"?: string }; Returns: {
              "is_manager": boolean,"job_title": string,"name": string,"user_id": string
            }[]
                           },
"chat_conversation":
{ Args: { "p_conversation_id": string,"p_organisation_id": string }; Returns: Json
                           },
"chat_create_group":
{ Args: { "p_organisation_id": string,"p_title": string,"p_user_ids": (string)[] }; Returns: string
                           },
"chat_edit_message":
{ Args: { "p_body": string,"p_everyone"?: boolean,"p_mentions"?: (string)[],"p_message_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"chat_file_dropped":
{ Args: { "p_actor": string,"p_file_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"chat_file_mine":
{ Args: { "p_file_id": string,"p_organisation_id": string }; Returns: Json
                           },
"chat_file_ready":
{ Args: { "p_actor": string,"p_bytes": number,"p_duration_ms"?: number,"p_file_id": string,"p_height"?: number,"p_organisation_id": string,"p_small_bytes"?: number,"p_small_key"?: string,"p_width"?: number }; Returns: boolean
                           },
"chat_file_space":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"chat_file_start":
{ Args: { "p_bytes": number,"p_conversation_id": string,"p_ext": string,"p_file_id": string,"p_kind": string,"p_name"?: string,"p_organisation_id": string }; Returns: Json
                           },
"chat_files_open":
{ Args: { "p_file_ids": (string)[],"p_organisation_id": string,"p_small"?: boolean }; Returns: {
              "id": string,"key": string,"small_key": string
            }[]
                           },
"chat_files_swept":
{ Args: { "p_file_ids": (string)[],"p_what": string }; Returns: number
                           },
"chat_files_to_sweep":
{ Args: { "p_limit"?: number }; Returns: {
              "file_id": string,"names": (string)[],"what": string
            }[]
                           },
"chat_groups_preview":
{ Args: { "p_organisation_id": string }; Returns: {
              "biggest": number,"groups": number,"kind": string,"over_limit": number,"people": number
            }[]
                           },
"chat_left_groups":
{ Args: { "p_organisation_id": string }; Returns: {
              "conversation_id": string,"left_at": string,"title": string,"writers": Json
            }[]
                           },
"chat_list":
{ Args: { "p_before_at"?: string,"p_before_id"?: string,"p_limit"?: number,"p_organisation_id": string }; Returns: {
              "active_at": string,"conversation_id": string,"kind": string,"last_body": string,"last_file": Json,"last_removed": boolean,"last_sender_id": string,"last_sender_name": string,"last_seq": number,"muted": boolean,"other_user_id": string,"title": string,"unread": number
            }[]
                           },
"chat_mark_read":
{ Args: { "p_conversation_id": string,"p_organisation_id": string,"p_seq": number }; Returns: number
                           },
"chat_messages_page":
{ Args: { "p_after_seq"?: number,"p_before_seq"?: number,"p_conversation_id": string,"p_limit"?: number,"p_organisation_id": string }; Returns: {
              "body": string,"created_at": string,"edited_at": string,"extras": Json,"file": Json,"id": string,"mine": boolean,"removed_at": string,"sender_name": string,"sender_user_id": string,"seq": number
            }[]
                           },
"chat_my_messages":
{ Args: { "p_after_at"?: string,"p_after_id"?: string,"p_limit"?: number,"p_organisation_id": string }; Returns: {
              "body": string,"by_company": boolean,"chat": string,"created_at": string,"edited_at": string,"file": string,"id": string,"removed_at": string
            }[]
                           },
"chat_react":
{ Args: { "p_kind"?: string,"p_message_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"chat_read_notice":
{ Args: { "p_organisation_id": string,"p_version": string }; Returns: boolean
                           },
"chat_remove_member":
{ Args: { "p_conversation_id": string,"p_organisation_id": string,"p_user_id": string }; Returns: boolean
                           },
"chat_remove_message":
{ Args: { "p_message_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"chat_report":
{ Args: { "p_around"?: boolean,"p_message_id": string,"p_note"?: string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"chat_report_act":
{ Args: { "p_action": string,"p_message_id"?: string,"p_note"?: string,"p_organisation_id": string,"p_report_id": string }; Returns: boolean
                           },
"chat_report_check":
{ Args: { "p_message_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"chat_report_files":
{ Args: { "p_file_ids": (string)[],"p_organisation_id": string,"p_report_id": string }; Returns: {
              "id": string,"key": string,"small_key": string
            }[]
                           },
"chat_report_left":
{ Args: { "p_about": string,"p_around"?: boolean,"p_conversation_id": string,"p_note"?: string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"chat_report_open":
{ Args: { "p_organisation_id": string,"p_report_id": string }; Returns: Json
                           },
"chat_reports_list":
{ Args: { "p_closed"?: boolean,"p_limit"?: number,"p_organisation_id": string }; Returns: {
              "about_name": string,"chat_kind": string,"closed_at": string,"created_at": string,"id": string,"opened": boolean,"reason": string
            }[]
                           },
"chat_reports_waiting":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"chat_send":
{ Args: { "p_body": string,"p_client_key": string,"p_conversation_id": string,"p_everyone"?: boolean,"p_mentions"?: (string)[],"p_organisation_id": string,"p_reply_to"?: number,"p_with_file"?: boolean }; Returns: Json
                           },
"chat_send_urgent":
{ Args: { "p_body": string,"p_client_key": string,"p_conversation_id": string,"p_everyone"?: boolean,"p_mentions"?: (string)[],"p_organisation_id": string,"p_reply_to"?: number,"p_with_file"?: boolean }; Returns: Json
                           },
"chat_set_blocked":
{ Args: { "p_blocked": boolean,"p_conversation_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"chat_set_muted":
{ Args: { "p_conversation_id": string,"p_muted": boolean,"p_organisation_id": string }; Returns: boolean
                           },
"chat_start_direct":
{ Args: { "p_organisation_id": string,"p_user_id": string }; Returns: string
                           },
"chat_state":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"chat_switch_preview":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"chat_urgent_seqs":
{ Args: { "p_after_seq"?: number,"p_before_seq"?: number,"p_conversation_id": string,"p_organisation_id": string }; Returns: number[]
                           },
"check_hand_cash":
{ Args: { "p_organisation_id": string,"p_payment_id": string }; Returns: undefined
                           },
"check_worker_document":
{ Args: { "p_accept": boolean,"p_document_id": string,"p_expires_on"?: string,"p_issued_on"?: string,"p_organisation_id": string,"p_reason"?: string,"p_replaces"?: string }; Returns: Json
                           },
"check_worker_document_upload":
{ Args: { "p_actor": string,"p_file_id": string,"p_organisation_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: undefined
                           },
"checklist_counts":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"checklist_settings":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"checklist_task":
{ Args: { "p_organisation_id": string,"p_task_id": string }; Returns: Json
                           },
"checklists_companies":
{ Args: { "p_after"?: string,"p_limit"?: number }; Returns: string[]
                           },
"checklists_daily":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"checklists_left":
{ Args: { "p_kind"?: string,"p_late"?: boolean,"p_limit"?: number,"p_name"?: string,"p_organisation_id": string }; Returns: Json
                           },
"checklists_page":
{ Args: { "p_kind"?: string,"p_limit"?: number,"p_list": string,"p_offset"?: number,"p_organisation_id": string,"p_q"?: string }; Returns: Json
                           },
"checklists_to_tell":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"checklists_told":
{ Args: { "p_checklist_ids": (string)[],"p_organisation_id": string,"p_user_id": string }; Returns: undefined
                           },
"choose_company_plan":
{ Args: { "p_expected_workers": number,"p_organisation_id": string,"p_plan": string }; Returns: undefined
                           },
"choose_subscription_plan":
{ Args: { "p_committed_workers": number,"p_cycle": string,"p_organisation_id": string,"p_plan_code": string }; Returns: {
              "annual_end": string | null,
"annual_start": string | null,
"billing_anchor": string | null,
"cancel_applied_at": string | null,
"cancel_changes": number,
"cancel_changes_on": string | null,
"cancel_effective_on": string | null,
"cancel_requested_at": string | null,
"cancel_requested_by": string | null,
"chosen_at": string | null,
"chosen_by": string | null,
"chosen_committed_workers": number | null,
"chosen_cycle": string | null,
"chosen_plan_code": string | null,
"committed_workers": number | null,
"created_at": string,
"cycle": string,
"discount_bps": number,
"discount_reason": string | null,
"id": string,
"organisation_id": string,
"period_end": string | null,
"period_start": string | null,
"plan_code": string,
"status": string,
"status_since": string,
"trial_ends_on": string,
"trial_extended_at": string | null,
"trial_extended_by": string | null,
"trial_started_on": string,
"updated_at": string
            }
                          SetofOptions: {
        from: "*"
        to: "company_subscriptions"
        isOneToOne: true
        isSetofReturn: false
      } },
"claim_billing_email":
{ Args: { "p_actor": string,"p_cc_invoice_email": boolean,"p_client_cap": number,"p_company_cap": number,"p_contact_ids": (string)[],"p_invoice_id": string,"p_kind": string,"p_organisation_id": string,"p_platform_cap": number }; Returns: Json
                           },
"claim_chat_report_catch_up":
{ Args: Record<PropertyKey, never>; Returns: {
              "organisation_id": string,"user_id": string
            }[]
                           },
"claim_chat_report_email":
{ Args: { "p_report_id": string }; Returns: {
              "organisation_id": string,"user_id": string
            }[]
                           },
"claim_company_closure_notice":
{ Args: { "p_closure_id": string,"p_kind": string }; Returns: boolean
                           },
"claim_daily_digest_email":
{ Args: { "p_organisation_id": string,"p_platform_cap": number,"p_record": boolean,"p_ref_id": string }; Returns: boolean
                           },
"claim_inbox_email":
{ Args: { "p_global_cap": number,"p_item_id": string,"p_org_cap": number }; Returns: boolean
                           },
"claim_incident_high_email":
{ Args: { "p_incident_id": string,"p_organisation_id": string,"p_recipients": number }; Returns: boolean
                           },
"claim_manager_email":
{ Args: { "p_global_cap": number,"p_kind": string,"p_org_cap": number,"p_organisation_id": string,"p_recipients": number,"p_ref_id": string }; Returns: boolean
                           },
"claim_offer_email":
{ Args: { "p_kind": string,"p_organisation_id": string,"p_platform_cap": number,"p_ref": string }; Returns: boolean
                           },
"claim_project_notice_email":
{ Args: { "p_kind": string,"p_organisation_id": string,"p_recipients": number,"p_ref_id": string }; Returns: boolean
                           },
"claim_project_task_reminders":
{ Args: { "p_assignees": number }; Returns: {
              "assignee_membership_id": string,"assignee_user_id": string,"assignee_worker_id": string,"due_date": string,"organisation_id": string,"project_name": string,"reminder_id": string,"task_id": string,"title": string
            }[]
                           },
"claim_public_application":
{ Args: { "p_address": string,"p_code": string,"p_cv_bytes"?: number,"p_network"?: string }; Returns: Json
                           },
"claim_receipt_email":
{ Args: { "p_actor": string,"p_cc_invoice_email": boolean,"p_client_cap": number,"p_company_cap": number,"p_contact_ids": (string)[],"p_organisation_id": string,"p_platform_cap": number,"p_receipt_id": string }; Returns: Json
                           },
"claim_reminder_email":
{ Args: { "p_cc_invoice_email": boolean,"p_client_cap": number,"p_client_id": string,"p_company_cap": number,"p_contact_ids": (string)[],"p_invoice_ids": (string)[],"p_organisation_id": string,"p_outstanding": (string)[],"p_platform_cap": number,"p_steps": (string)[] }; Returns: Json
                           },
"claim_shift":
{ Args: { "p_offer_id": string,"p_organisation_id": string,"p_swap_assignment_id"?: string }; Returns: string
                           },
"claim_staff_query_reminders":
{ Args: { "p_limit": number }; Returns: {
              "organisation_id": string,"query_id": string,"reply_by": string,"subject": string,"worker_id": string
            }[]
                           },
"claim_subscription_notice":
{ Args: { "p_invoice_id": string,"p_kind": string,"p_organisation_id": string }; Returns: boolean
                           },
"claim_tablet":
{ Args: { "p_code_hash": string,"p_ip_key": string,"p_secret_hash": string }; Returns: {
              "device_id": string,"organisation_id": string,"outcome": string
            }[]
                           },
"clear_crew_photos":
{ Args: { "p_batch_ids": (string)[] }; Returns: number
                           },
"clear_punch_selfies":
{ Args: { "p_punch_ids": (string)[] }; Returns: number
                           },
"client_billing":
{ Args: { "p_client_id"?: string,"p_organisation_id": string }; Returns: {
              "billing_address": string,"billing_terms_days": number,"client_id": string,"deducts_wht": string,"legal_name": string,"notes": string,"rc_number": string,"state": string,"tin": string,"withholds_vat": boolean
            }[]
                           },
"close_company":
{ Args: { "p_organisation_id": string,"p_reason"?: string }; Returns: {
              "closed_on": string,"closure_id": string,"deletion_due_on": string
            }[]
                           },
"close_offer":
{ Args: { "p_note": string,"p_offer_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"close_office_post":
{ Args: { "p_last_day": string,"p_organisation_id": string,"p_post_id": string,"p_reason": string }; Returns: Json
                           },
"close_post":
{ Args: { "p_last_day": string,"p_organisation_id": string,"p_post_id": string,"p_reason": string }; Returns: Json
                           },
"close_staff_query":
{ Args: { "p_organisation_id": string,"p_outcome": string,"p_query_id": string }; Returns: string
                           },
"close_survey":
{ Args: { "p_organisation_id": string,"p_survey_id": string }; Returns: Json
                           },
"commit_import_batch":
{ Args: { "p_batch_id": string,"p_organisation_id": string,"p_rows": Json }; Returns: Json
                           },
"commit_worker_invite_resends":
{ Args: { "p_invites": Json,"p_organisation_id": string }; Returns: Json
                           },
"company_bank_approver_departures_due":
{ Args: { "p_organisation_id": string }; Returns: {
              "departed_at": string,"id": string,"new_role": string,"old_role": string,"organisation_id": string,"organisation_name": string,"user_id": string
            }[]
                           },
"company_closure_notices_due":
{ Args: Record<PropertyKey, never>; Returns: {
              "closed_on": string,"closure_id": string,"deletion_due_on": string,"kind": string,"organisation_id": string
            }[]
                           },
"company_deletion_plan":
{ Args: { "p_organisation_id": string }; Returns: {
              "row_count": number,"schema_name": string,"table_name": string
            }[]
                           },
"company_deletions_due":
{ Args: Record<PropertyKey, never>; Returns: {
              "closure_id": string,"deletion_due_on": string,"organisation_id": string
            }[]
                           },
"company_hold_of":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"company_storage_cleared":
{ Args: { "p_organisation_id": string }; Returns: undefined
                           },
"company_storage_objects":
{ Args: { "p_limit"?: number,"p_organisation_id": string }; Returns: {
              "bucket": string,"name": string
            }[]
                           },
"company_storage_to_clear":
{ Args: Record<PropertyKey, never>; Returns: {
              "organisation_id": string
            }[]
                           },
"complete_company_setup":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"confirm_bank_verification_solo":
{ Args: { "p_note"?: string,"p_organisation_id": string,"p_verification_id": string }; Returns: {
              "created_at": string,
"decided_by": string | null,
"decision": string,
"hold_ends_at": string | null,
"id": string,
"note": string | null,
"notified_at": string | null,
"organisation_id": string,
"reminded_at": string | null,
"verification_id": string
            }
                          SetofOptions: {
        from: "*"
        to: "bank_verification_decisions"
        isOneToOne: true
        isSetofReturn: false
      } },
"confirm_billing_accountant":
{ Args: { "p_note": string,"p_organisation_id": string }; Returns: undefined
                           },
"confirm_contract_document":
{ Args: { "p_actor": string,"p_document_id": string,"p_organisation_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: undefined
                           },
"confirm_letter":
{ Args: { "p_body_sha256": string,"p_letter_id": string,"p_organisation_id": string }; Returns: string
                           },
"confirm_payment":
{ Args: { "p_allocations": Json,"p_client_id": string,"p_credit_kept_kobo": string,"p_line_id": string,"p_organisation_id": string,"p_reason"?: string }; Returns: string
                           },
"confirm_payout_match":
{ Args: { "p_basis": string,"p_line_id": string,"p_organisation_id": string,"p_reason": string,"p_target_id": string }; Returns: string
                           },
"confirm_payout_supplement":
{ Args: { "p_file_sha256": string,"p_organisation_id": string,"p_supplement_id": string }; Returns: string
                           },
"confirm_payroll_approver":
{ Args: { "p_membership_id": string,"p_organisation_id": string }; Returns: string
                           },
"confirm_probation":
{ Args: { "p_note": string,"p_organisation_id": string,"p_worker_id": string }; Returns: string
                           },
"confirm_purchase_quote":
{ Args: { "p_actor": string,"p_organisation_id": string,"p_quote_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: undefined
                           },
"confirm_solo_org_bank_account":
{ Args: { "p_id": string,"p_organisation_id": string }; Returns: {
              "applies_after": string,"bank_account_last4": string,"id": string,"status": Database["public"]['Enums']["org_bank_account_status"]
            }[]
                           },
"confirm_tax_rule_set":
{ Args: { "p_note": string,"p_organisation_id": string,"p_rule_set_id": string }; Returns: undefined
                           },
"confirm_training":
{ Args: { "p_assignment_ids": (string)[],"p_completed_on"?: string,"p_organisation_id": string }; Returns: Json
                           },
"confirm_worker_certificate":
{ Args: { "p_certificate_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"contract_welcome_allowed":
{ Args: { "p_contact_ids": (string)[],"p_contract_id": string,"p_organisation_id": string }; Returns: string[]
                           },
"contractor_batch_download":
{ Args: { "p_batch_id": string,"p_organisation_id": string,"p_reason"?: string }; Returns: string
                           },
"contractor_file_plan":
{ Args: { "p_organisation_id": string,"p_payment_ids": (string)[],"p_with_ciphertext": boolean }; Returns: {
              "account_last4": string,"account_name": string,"account_number_enc": string,"bank_change_id": string,"bank_code": string,"bank_name": string,"contractor_name": string,"description": string,"net_kobo": string,"payment_id": string
            }[]
                           },
"copy_last_week":
{ Args: { "p_dry_run"?: boolean,"p_organisation_id": string,"p_site_id": string,"p_week_start": string }; Returns: Json
                           },
"copy_public_holidays":
{ Args: { "p_dry_run"?: boolean,"p_from_year": number,"p_organisation_id": string,"p_to_year": number }; Returns: Json
                           },
"correct_worker_document":
{ Args: { "p_document_id": string,"p_expires_on"?: string,"p_issued_on"?: string,"p_kind": string,"p_organisation_id": string,"p_reason": string,"p_replaces"?: string,"p_to_type_id"?: string,"p_to_worker_id"?: string }; Returns: string
                           },
"create_client":
{ Args: { "p_billing_address"?: string,"p_billing_terms_days"?: number,"p_contact_email"?: string,"p_contact_name"?: string,"p_contact_phone"?: string,"p_legal_name"?: string,"p_name": string,"p_notes"?: string,"p_organisation_id": string,"p_rc_number"?: string,"p_site_name"?: string,"p_state"?: string,"p_tin"?: string }; Returns: string
                           },
"create_contract":
{ Args: { "p_contract": Json,"p_organisation_id": string,"p_site_ids"?: (string)[] }; Returns: string
                           },
"create_custom_role":
{ Args: { "p_areas"?: (string)[],"p_lira_enabled"?: boolean,"p_name": string,"p_organisation_id": string,"p_packs": (Database["public"]['Enums']["membership_role"])[] }; Returns: string
                           },
"create_deposit_invoice_draft":
{ Args: { "p_actor": string,"p_draft": Json,"p_organisation_id": string }; Returns: Json
                           },
"create_first_organisation":
{ Args: { "p_name": string }; Returns: string
                           },
"create_invoice_drafts":
{ Args: { "p_actor": string,"p_drafts": Json,"p_organisation_id": string }; Returns: Json
                           },
"create_membership_invite":
{ Args: { "p_custom_role_id"?: string,"p_email": string,"p_organisation_id": string,"p_role": Database["public"]['Enums']["membership_role"] }; Returns: string
                           },
"create_off_cycle_run":
{ Args: { "p_note": string,"p_organisation_id": string,"p_pay_date": string,"p_period_start": string,"p_reason": string,"p_worker_ids": (string)[] }; Returns: string
                           },
"create_organisation":
{ Args: { "p_name": string }; Returns: string
                           },
"create_payroll_run":
{ Args: { "p_organisation_id": string,"p_pay_date"?: string,"p_period_start": string }; Returns: string
                           },
"create_self_onboarding_invite":
{ Args: { "p_department_id"?: string,"p_email": string,"p_job_title"?: string,"p_line_manager_membership_id"?: string,"p_line_manager_worker_id"?: string,"p_on_payroll"?: boolean,"p_organisation_id": string,"p_role": string }; Returns: {
              "invite_expires_at": string,"invite_id": string,"token": string
            }[]
                           },
"create_weekly_run":
{ Args: { "p_organisation_id": string,"p_pay_date": string,"p_week_start": string }; Returns: string
                           },
"create_worker":
{ Args: { "p_pay_rate"?: Json,"p_worker": Json }; Returns: string
                           },
"create_worker_details_link":
{ Args: { "p_delivery": string,"p_organisation_id": string,"p_sections": (string)[],"p_worker_id": string }; Returns: {
              "link_check_kind": string,"link_expires_at": string,"link_id": string,"replaced": boolean,"token": string
            }[]
                           },
"create_worker_invites":
{ Args: { "p_organisation_id": string,"p_sent_via": string,"p_worker_ids": (string)[] }; Returns: {
              "invite_expires_at": string,"invite_id": string,"invite_worker_id": string,"token": string
            }[]
                           },
"crew_day_clients":
{ Args: { "p_organisation_id": string }; Returns: {
              "client_name": string,"line_id": string,"posted": boolean
            }[]
                           },
"crew_leave_requests":
{ Args: { "p_organisation_id": string }; Returns: {
              "balance": number,"counting": string,"created_at": string,"days": number,"end_date": string,"half": string,"id": string,"leave_type_name": string,"needs_certificate": boolean,"open_shifts": Json,"other_pending": number,"reason": string,"staff_id": string,"start_date": string,"worker_id": string,"worker_name": string
            }[]
                           },
"crew_photos_due":
{ Args: { "p_limit"?: number }; Returns: {
              "batch_id": string,"photo_path": string
            }[]
                           },
"crew_team_size":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"crew_timesheet_days":
{ Args: { "p_organisation_id": string }; Returns: {
              "dispute_reason": string,"early_minutes": number,"ends_at": string,"exceptions": (string)[],"late_minutes": number,"line_id": string,"needs_review": boolean,"ot_minutes": number,"post_name": string,"running": boolean,"scheduled_minutes": number,"site_name": string,"staff_id": string,"starts_at": string,"status": string,"work_date": string,"worked_minutes": number,"worker_id": string,"worker_name": string
            }[]
                           },
"crew_today":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"daily_digest_facts":
{ Args: { "p_cur_from": string,"p_cur_to": string,"p_decides_all": boolean,"p_keys": (string)[],"p_organisation_id": string,"p_people_viewers"?: (string)[],"p_prev_from": string,"p_prev_to": string,"p_user_id": string }; Returns: Json
                           },
"data_export_catalog":
{ Args: Record<PropertyKey, never>; Returns: {
              "area": string,"columns": Json,"key_columns": (string)[],"table_name": string,"worker_columns": (string)[]
            }[]
                           },
"data_export_off_tables":
{ Args: { "p_export_id": string,"p_kind": string }; Returns: {
              "part": string,"table_name": string
            }[]
                           },
"data_export_parts":
{ Args: { "p_organisation_id": string }; Returns: {
              "files": number,"part": string,"size_bytes": number
            }[]
                           },
"data_export_rows":
{ Args: { "p_after"?: string,"p_export_id": string,"p_kind": string,"p_limit"?: number,"p_offset"?: number,"p_table": string,"p_worker_column"?: string }; Returns: Json[]
                           },
"data_export_storage_objects":
{ Args: { "p_after_bucket"?: string,"p_after_name"?: string,"p_export_id": string,"p_limit"?: number }; Returns: {
              "bucket": string,"name": string,"size_bytes": number
            }[]
                           },
"data_export_storage_summary":
{ Args: { "p_organisation_id": string }; Returns: {
              "files": number,"size_bytes": number
            }[]
                           },
"data_export_worker_alerts":
{ Args: { "p_export_id": string }; Returns: Json
                           },
"data_export_worker_audit":
{ Args: { "p_after_at"?: string,"p_after_id"?: string,"p_export_id": string,"p_limit"?: number }; Returns: {
              "action": string,"actor_id": string,"after": Json,"at": string,"before": Json,"channel": string,"entity": string,"entity_id": string,"id": string,"reason": string
            }[]
                           },
"data_export_worker_files":
{ Args: { "p_export_id": string }; Returns: {
              "bucket": string,"name": string,"size_bytes": number,"source": string
            }[]
                           },
"data_export_worker_letters_back":
{ Args: { "p_export_id": string }; Returns: Json
                           },
"data_export_worker_locations":
{ Args: { "p_export_id": string }; Returns: {
              "latitude": number,"longitude": number,"punch_id": string
            }[]
                           },
"data_export_worker_offers":
{ Args: { "p_export_id": string }; Returns: Json
                           },
"data_export_worker_withheld":
{ Args: { "p_export_id": string }; Returns: string[]
                           },
"decide_bank_verification":
{ Args: { "p_decision": string,"p_note"?: string,"p_organisation_id": string,"p_verification_id": string }; Returns: {
              "created_at": string,
"decided_by": string | null,
"decision": string,
"hold_ends_at": string | null,
"id": string,
"note": string | null,
"notified_at": string | null,
"organisation_id": string,
"reminded_at": string | null,
"verification_id": string
            }
                          SetofOptions: {
        from: "*"
        to: "bank_verification_decisions"
        isOneToOne: true
        isSetofReturn: false
      } },
"decide_contractor_bank_change":
{ Args: { "p_change_id": string,"p_decision": string,"p_note": string,"p_organisation_id": string }; Returns: undefined
                           },
"decide_contractor_payment":
{ Args: { "p_decision": string,"p_note": string,"p_organisation_id": string,"p_payment_id": string }; Returns: undefined
                           },
"decide_expense_claim":
{ Args: { "p_approve": boolean,"p_business"?: boolean,"p_claim_id": string,"p_organisation_id": string,"p_project_id"?: string,"p_reason"?: string,"p_rebillable"?: boolean,"p_step": string,"p_tag_id"?: string,"p_tag_kind"?: string }; Returns: Json
                           },
"decide_extra_approval":
{ Args: { "p_approve": boolean,"p_business"?: boolean,"p_id": string,"p_kind": string,"p_organisation_id": string,"p_reason"?: string }; Returns: Json
                           },
"decide_goal":
{ Args: { "p_goal_id": string,"p_organisation_id": string,"p_reason"?: string,"p_seen"?: string,"p_step": string }; Returns: undefined
                           },
"decide_leave_hr":
{ Args: { "p_certificate_seen"?: boolean,"p_decision": string,"p_dry_run"?: boolean,"p_note"?: string,"p_organisation_id": string,"p_request_id": string }; Returns: Json
                           },
"decide_leave_line_manager":
{ Args: { "p_certificate_seen"?: boolean,"p_decision": string,"p_note"?: string,"p_organisation_id": string,"p_request_id": string }; Returns: Json
                           },
"decide_org_bank_account":
{ Args: { "p_decision": string,"p_id": string,"p_note"?: string,"p_organisation_id": string }; Returns: {
              "applies_after": string,"bank_account_last4": string,"id": string,"status": Database["public"]['Enums']["org_bank_account_status"]
            }[]
                           },
"decide_owner_change":
{ Args: { "p_change_id": string,"p_decision": string,"p_organisation_id": string }; Returns: {
              "change_id": string,"change_status": Database["public"]['Enums']["owner_change_status"],"invite_token": string
            }[]
                           },
"decide_pay_grade_change":
{ Args: { "p_change_id": string,"p_decision": string,"p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: number
                           },
"decide_pay_review":
{ Args: { "p_decision": string,"p_no_approver_known"?: boolean,"p_organisation_id": string,"p_review_id": string }; Returns: number
                           },
"decide_project_budget_line":
{ Args: { "p_decision": string,"p_organisation_id": string,"p_project_id": string,"p_reason"?: string,"p_version_id": string }; Returns: Json
                           },
"decide_project_phase_review":
{ Args: { "p_decision": string,"p_organisation_id": string,"p_reason"?: string,"p_review_id": string }; Returns: Json
                           },
"decide_project_scope_change":
{ Args: { "p_change_id": string,"p_decision": string,"p_organisation_id": string,"p_reason"?: string }; Returns: Json
                           },
"decide_purchase_request":
{ Args: { "p_approve": boolean,"p_organisation_id": string,"p_reason"?: string,"p_request_id": string,"p_version": number }; Returns: Json
                           },
"decide_shift_claim":
{ Args: { "p_approve": boolean,"p_claim_id": string,"p_dry_run"?: boolean,"p_organisation_id": string,"p_reason"?: string }; Returns: Json
                           },
"decide_supplier_bill":
{ Args: { "p_bill_id": string,"p_decision": string,"p_note"?: string,"p_organisation_id": string }; Returns: undefined
                           },
"declare_payroll_relief":
{ Args: { "p_annual_kobo": string,"p_kind": string,"p_organisation_id": string,"p_reason": string,"p_supersedes_id"?: string,"p_tax_year": number,"p_worker_id": string }; Returns: string
                           },
"decline_letter":
{ Args: { "p_letter_id": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"delete_company_data":
{ Args: { "p_confirm": string,"p_organisation_id": string }; Returns: Json
                           },
"delete_job_applicant":
{ Args: { "p_applicant_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"delete_survey_draft":
{ Args: { "p_organisation_id": string,"p_survey_id": string }; Returns: undefined
                           },
"department_subtree":
{ Args: { "p_department_id": string,"p_organisation_id": string }; Returns: string[]
                           },
"discard_invoice_draft":
{ Args: { "p_expected_sha": string,"p_invoice_id": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"discard_off_cycle_run":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_run_id": string }; Returns: undefined
                           },
"discard_regular_run":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_run_id": string }; Returns: Json
                           },
"dismiss_company_checklist":
{ Args: { "p_checklist_key": string,"p_organisation_id": string }; Returns: Json
                           },
"dismiss_setup_checklist":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"dispute_timesheet_line":
{ Args: { "p_line_id": string,"p_reason": string }; Returns: Json
                           },
"edit_goal":
{ Args: { "p_description"?: string,"p_due_on": string,"p_goal_id": string,"p_organisation_id": string,"p_title": string }; Returns: undefined
                           },
"email_closed_to":
{ Args: { "p_email": string,"p_organisation_id"?: string }; Returns: boolean
                           },
"email_link_allowed":
{ Args: { "p_keys": (string)[] }; Returns: boolean
                           },
"end_contract":
{ Args: { "p_contract_id": string,"p_end_date": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"end_employment":
{ Args: { "p_end_date": string,"p_organisation_id": string,"p_worker_id": string }; Returns: undefined
                           },
"end_employment_with_notice":
{ Args: { "p_category": string,"p_end_date": string,"p_notice_days": number,"p_notice_in_lieu": boolean,"p_notice_on": string,"p_notice_reason": string,"p_organisation_id": string,"p_reason": string,"p_redundancy_confirmed": boolean,"p_worker_ids": (string)[] }; Returns: Json
                           },
"end_other_sessions":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"end_probation_employment":
{ Args: { "p_end_date": string,"p_organisation_id": string,"p_reason": string,"p_worker_id": string }; Returns: string
                           },
"end_stand_in":
{ Args: { "p_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"ensure_leave_year":
{ Args: { "p_organisation_id": string,"p_year": number }; Returns: number
                           },
"ensure_tax_rule_set":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"ensure_vat_rate":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"equipment_counts":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"equipment_held_by":
{ Args: { "p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"equipment_item":
{ Args: { "p_item_id": string,"p_organisation_id": string }; Returns: Json
                           },
"equipment_register":
{ Args: { "p_kind_id"?: string,"p_limit"?: number,"p_offset"?: number,"p_organisation_id": string,"p_q"?: string,"p_site_id"?: string,"p_view": string }; Returns: Json
                           },
"equipment_signed_on_paper":
{ Args: { "p_document_id"?: string,"p_movement_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"equipment_to_do":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"equipment_to_give":
{ Args: { "p_limit"?: number,"p_organisation_id": string,"p_q"?: string }; Returns: Json
                           },
"expense_claims_list":
{ Args: { "p_claim_id"?: string,"p_group"?: string,"p_limit"?: number,"p_offset"?: number,"p_organisation_id": string }; Returns: Json
                           },
"expense_claims_not_on_run":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: number
                           },
"expense_claims_to_decide":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"expense_receipt_path":
{ Args: { "p_claim_id": string,"p_organisation_id": string }; Returns: string
                           },
"expense_state":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"expense_tag_options":
{ Args: { "p_claim_id": string,"p_organisation_id": string }; Returns: Json
                           },
"expire_self_onboarding_submissions":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"expire_worker_detail_links":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"extend_subscription_trial":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"extra_approvals_waiting":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"extra_waiting_for":
{ Args: { "p_ids": (string)[],"p_kind": string,"p_organisation_id": string }; Returns: {
              "id": string,"waiting_for": string
            }[]
                           },
"feature_paused_for":
{ Args: { "p_feature": string,"p_organisation_id": string }; Returns: boolean
                           },
"file_accepted_offer":
{ Args: { "p_offer_id": string }; Returns: string
                           },
"file_signed_letter":
{ Args: { "p_letter_id": string,"p_organisation_id": string }; Returns: string
                           },
"finish_bank_account_lookup":
{ Args: { "p_account_name"?: string,"p_id": string,"p_source"?: string,"p_status": Database["public"]['Enums']["bank_lookup_status"] }; Returns: boolean
                           },
"finish_data_export":
{ Args: { "p_export_id": string }; Returns: boolean
                           },
"finish_invoice_send":
{ Args: { "p_error_name": string,"p_message_id": string,"p_organisation_id": string,"p_send_id": string,"p_status": string }; Returns: undefined
                           },
"finish_profile_photo":
{ Args: { "p_organisation_id": string,"p_photo_id": string }; Returns: {
              "photo_id": string,"storage_path": string
            }[]
                           },
"forget_supplier_bill_files":
{ Args: { "p_file_ids": (string)[] }; Returns: number
                           },
"google_link_notice_done":
{ Args: { "p_identity_id": string }; Returns: undefined
                           },
"google_link_notices_due":
{ Args: { "p_limit": number }; Returns: {
              "identity_id": string,"user_id": string
            }[]
                           },
"group_letter_follows":
{ Args: { "p_group_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"group_worker_ids":
{ Args: { "p_group_id": string,"p_organisation_id": string }; Returns: (string)[]
                           },
"half_leave_days":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "leave_date": string,"worker_id": string
            }[]
                           },
"hand_payments_to_look_at":
{ Args: { "p_organisation_id": string }; Returns: {
              "payment_id": string,"why": string
            }[]
                           },
"headcount_view":
{ Args: { "p_first_month": string,"p_months": number,"p_organisation_id": string }; Returns: Json
                           },
"id_card_check":
{ Args: { "p_address_key": string,"p_code_hash": string }; Returns: {
              "full_name": string,"job_title": string,"organisation_logo_path": string,"organisation_name": string,"organisation_phone": string,"photo_path": string,"staff_id": string,"state": string,"timezone": string,"valid_until": string
            }[]
                           },
"id_card_download_allowed":
{ Args: { "p_organisation_id": string }; Returns: boolean
                           },
"id_card_files_to_delete":
{ Args: { "p_limit"?: number }; Returns: {
              "photo_path": string
            }[]
                           },
"id_card_people":
{ Args: { "p_organisation_id": string,"p_version": string,"p_worker_ids"?: (string)[] }; Returns: {
              "card_id": string,"card_valid_until": string,"department_id": string,"department_name": string,"details_changed": boolean,"full_name": string,"job_title": string,"notice_again": boolean,"notice_read_at": string,"notice_source": string,"own": boolean,"photo_id": string,"photo_path": string,"picture_changed": boolean,"staff_id": string,"state": string,"worker_id": string
            }[]
                           },
"id_cards_printed":
{ Args: { "p_card_ids": (string)[],"p_organisation_id": string }; Returns: {
              "card_id": string,"printed_at": string
            }[]
                           },
"id_cards_working":
{ Args: { "p_card_ids": (string)[],"p_organisation_id": string }; Returns: {
              "card_id": string,"works": boolean
            }[]
                           },
"ignore_statement_line":
{ Args: { "p_line_id": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"import_equipment":
{ Args: { "p_expected"?: Json,"p_organisation_id": string,"p_request_id": string,"p_rows": Json,"p_save"?: boolean }; Returns: Json
                           },
"import_payroll_opening_balances":
{ Args: { "p_as_of_month": string,"p_organisation_id": string,"p_reason": string,"p_rows": Json,"p_tax_year": number }; Returns: number
                           },
"invoice_contract_deposits":
{ Args: { "p_contract_id": string,"p_invoice_id"?: string,"p_organisation_id": string }; Returns: Json
                           },
"invoice_document_bank_at":
{ Args: { "p_invoice_id": string,"p_organisation_id": string }; Returns: string
                           },
"invoice_draft_inputs":
{ Args: { "p_contract_id": string,"p_invoice_id"?: string,"p_issue_date": string,"p_organisation_id": string,"p_period_from": string,"p_period_to": string }; Returns: Json
                           },
"invoice_hand_paid":
{ Args: { "p_organisation_id": string }; Returns: {
              "cash_kobo": number,"invoice_id": string,"transfer_kobo": number
            }[]
                           },
"invoice_issue_bank":
{ Args: { "p_issue_date": string,"p_organisation_id": string }; Returns: {
              "account_id": string,"replaced_on": string
            }[]
                           },
"invoice_vat_rate_on":
{ Args: { "p_on": string,"p_organisation_id": string }; Returns: number
                           },
"issue_bank_verification_cancel_token":
{ Args: { "p_decision_id": string,"p_token_hash": string,"p_token_id": string,"p_user_id": string }; Returns: string
                           },
"issue_id_card":
{ Args: { "p_card_id": string,"p_code_hash": string,"p_code_key_version": number,"p_keep_old"?: boolean,"p_kind"?: string,"p_organisation_id": string,"p_photo_ext": string,"p_photo_id"?: string,"p_photo_source": string,"p_reason"?: string,"p_replaces"?: string,"p_version": string,"p_worker_id": string }; Returns: {
              "card_id": string,"valid_until": string
            }[]
                           },
"issue_project_review_link":
{ Args: { "p_link_id": string,"p_organisation_id": string,"p_review_id": string,"p_token_hash": string }; Returns: Json
                           },
"issue_solo_bank_cancel_token":
{ Args: { "p_account_id": string,"p_token_hash": string,"p_token_id": string,"p_user_id": string }; Returns: string
                           },
"issue_subscription_invoice":
{ Args: { "p_cycle": string,"p_due_date": string,"p_expected_total_kobo": number,"p_issue_date": string,"p_kind": string,"p_lines": Json,"p_organisation_id": string,"p_period_end": string,"p_period_start": string,"p_plan_code": string,"p_provider_env": string,"p_requested_by": string,"p_seller_tin": string,"p_vat_rate_bps": number,"p_vat_registered": boolean,"p_worker_count_id": string }; Returns: {
              "buyer_address": string | null,
"buyer_name": string,
"buyer_tin": string | null,
"created_at": string,
"credited": boolean,
"currency": string,
"cycle": string,
"discount_bps": number,
"discount_kobo": number,
"due_date": string,
"id": string,
"issue_date": string,
"kind": string,
"net_kobo": number,
"number": string,
"organisation_id": string,
"period_end": string,
"period_start": string,
"plan_code": string,
"plan_version_id": string,
"provider_env": string,
"requested_by": string | null,
"seller_tin": string | null,
"seller_vat_registered": boolean,
"subtotal_kobo": number,
"total_kobo": number,
"vat_kobo": number,
"vat_rate_bps": number,
"worker_count_id": string | null
            }
                          SetofOptions: {
        from: "*"
        to: "subscription_invoices"
        isOneToOne: true
        isSetofReturn: false
      } },
"job_applicant_cv":
{ Args: { "p_applicant_id": string,"p_organisation_id": string }; Returns: {
              "file_name": string,"storage_path": string
            }[]
                           },
"join_offer":
{ Args: { "p_offer_id": string,"p_organisation_id": string,"p_other_name"?: boolean,"p_worker_id": string }; Returns: string
                           },
"keep_as_credit":
{ Args: { "p_client_id": string,"p_line_id": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"labour_cost_lines":
{ Args: { "p_after"?: string,"p_from": string,"p_limit"?: number,"p_organisation_id": string,"p_to": string }; Returns: {
              "approved_minutes": number,"basis": string,"bucket": string,"contract_id": string,"cost_kobo": number,"currency": string,"line_key": string,"month": string,"off_minutes": number,"period_end": string,"period_start": string,"run_id": string,"site_id": string,"worker_id": string
            }[]
                           },
"leave_balances":
{ Args: { "p_organisation_id": string,"p_worker_ids"?: (string)[],"p_year": number }; Returns: {
              "adjusted": number,"available": number,"balance": number,"carried": number,"granted": number,"leave_type_id": string,"pending": number,"taken": number,"to_come": number,"worker_id": string
            }[]
                           },
"leave_change_counts":
{ Args: { "p_dates"?: (string)[],"p_from"?: string,"p_leave_type_id"?: string,"p_organisation_id": string,"p_to"?: string }; Returns: {
              "approved": number,"waiting": number
            }[]
                           },
"leave_dates":
{ Args: { "p_from"?: string,"p_organisation_id": string,"p_request_id"?: string,"p_to"?: string,"p_worker_ids"?: (string)[] }; Returns: {
              "end_date": string,"start_date": string,"worker_id": string
            }[]
                           },
"leave_day_count":
{ Args: { "p_from": string,"p_leave_type_id": string,"p_organisation_id": string,"p_to": string,"p_worker_id": string }; Returns: {
              "days": number,"shifts": number,"site_names": (string)[]
            }[]
                           },
"leave_extra_decisions":
{ Args: { "p_ids": (string)[],"p_organisation_id": string }; Returns: {
              "actor_name": string,"decided_at": string,"decision": string,"id": string,"note": string
            }[]
                           },
"leave_request_list":
{ Args: { "p_from"?: string,"p_organisation_id": string,"p_request_id"?: string,"p_statuses"?: (string)[],"p_to"?: string }; Returns: {
              "can_cancel": boolean,"can_decide_step1": boolean,"can_decide_step2": boolean,"cancel_reason": string,"cancelled_at": string,"certificate_seen": boolean,"counting": string,"created_at": string,"days": number,"decided_at": string,"department_name": string,"end_date": string,"half": string,"has_line_manager": boolean,"hr_actor_name": string,"hr_decided_at": string,"hr_decision": string,"hr_note": string,"id": string,"leave_type_id": string,"leave_type_name": string,"leave_year": number,"line_manager_name": string,"lm_actor_name": string,"lm_decided_at": string,"lm_decision": string,"lm_note": string,"needs_certificate": boolean,"pay_below_service": boolean,"pay_percent": number,"reason": string,"staff_id": string,"start_date": string,"status": string,"worker_id": string,"worker_name": string
            }[]
                           },
"leave_year_organisations":
{ Args: Record<PropertyKey, never>; Returns: string[]
                           },
"leaver_tasks_open":
{ Args: { "p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"letter_counts":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"letter_facts":
{ Args: { "p_letter_id": string,"p_organisation_id": string }; Returns: Json
                           },
"letter_preview":
{ Args: { "p_audience": string,"p_categories"?: (Database["public"]['Enums']["worker_category"])[],"p_department_ids"?: (string)[],"p_office_ids"?: (string)[],"p_organisation_id": string,"p_show_worker_id"?: string,"p_template_id": string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"letter_sends":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"letter_signed_on_paper":
{ Args: { "p_document_id": string,"p_letter_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"letters_by_template":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"letters_daily":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"letters_list":
{ Args: { "p_limit"?: number,"p_list": string,"p_offset"?: number,"p_organisation_id": string,"p_policy_send_id"?: string,"p_template_id"?: string,"p_worker_id"?: string }; Returns: Json
                           },
"letters_to_finish":
{ Args: { "p_limit"?: number }; Returns: {
              "letter_id": string,"organisation_id": string
            }[]
                           },
"link_hand_payments":
{ Args: { "p_line_id": string,"p_organisation_id": string,"p_other_client"?: boolean,"p_payment_ids": (string)[] }; Returns: undefined
                           },
"link_own_clock_record_sole_owner":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: Json
                           },
"lira_add_leave_entitlement_version":
{ Args: { "p_carry_over_cap_days"?: number,"p_days_per_year": number,"p_expected_version"?: string,"p_from": string,"p_leave_type_id": string,"p_organisation_id": string,"p_pay_min_service_months"?: number,"p_pay_percent": number }; Returns: Json
                           },
"lira_apply_leave_preset":
{ Args: { "p_expected": Json,"p_from"?: string,"p_organisation_id": string,"p_preset": string }; Returns: Json
                           },
"lira_begin_question":
{ Args: { "p_finish_hash": string,"p_model": string,"p_organisation_id": string }; Returns: string
                           },
"lira_begin_supervisor_question":
{ Args: { "p_finish_hash": string,"p_model": string,"p_organisation_id": string }; Returns: string
                           },
"lira_begin_worker_question":
{ Args: { "p_finish_hash": string,"p_model": string,"p_organisation_id": string }; Returns: string
                           },
"lira_card_finish":
{ Args: { "p_card_id": string,"p_outcome": string }; Returns: undefined
                           },
"lira_card_issue":
{ Args: { "p_capability": string,"p_input": Json,"p_input_sha256": string,"p_organisation_id": string,"p_token_sha256": string,"p_user_id": string }; Returns: string
                           },
"lira_card_take":
{ Args: { "p_arm_sha256": string,"p_card_id": string,"p_organisation_id": string,"p_token_sha256": string,"p_user_id": string }; Returns: Json
                           },
"lira_fill_approve_day":
{ Args: { "p_approve_reason": string,"p_kind": string,"p_line_id": string,"p_minutes": number,"p_organisation_id": string,"p_pinned": Json,"p_reason": string }; Returns: Json
                           },
"lira_finish_question":
{ Args: { "p_finish_token": string,"p_input_tokens": number,"p_output_tokens": number,"p_status": string,"p_tool_calls": number,"p_usage_id": string }; Returns: undefined
                           },
"lira_query_draft_facts":
{ Args: { "p_from": string,"p_kind": string,"p_organisation_id": string,"p_to": string,"p_worker_id": string }; Returns: Json
                           },
"lira_run_never_signed_in":
{ Args: { "p_limit"?: number,"p_organisation_id": string,"p_run_id": string }; Returns: Json
                           },
"lira_run_sign_in_counts":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: Json
                           },
"lira_save_leave_type":
{ Args: { "p_counting": string,"p_expected": Json,"p_leave_type_id": string,"p_min_service_months": number,"p_name": string,"p_needs_certificate": boolean,"p_organisation_id": string,"p_paid": boolean,"p_status": string }; Returns: string
                           },
"lira_set_work_week":
{ Args: { "p_days": (number)[],"p_expected": (number)[],"p_organisation_id": string }; Returns: (number)[]
                           },
"lira_supervisor_card_issue":
{ Args: { "p_capability": string,"p_input": Json,"p_input_sha256": string,"p_organisation_id": string,"p_token_sha256": string,"p_user_id": string }; Returns: string
                           },
"lira_supervisor_card_take":
{ Args: { "p_arm_sha256": string,"p_card_id": string,"p_organisation_id": string,"p_token_sha256": string,"p_user_id": string }; Returns: Json
                           },
"lira_timesheet_posted_days":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: string[]
                           },
"lira_timesheet_review_days":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: string[]
                           },
"lira_worker_card_issue":
{ Args: { "p_capability": string,"p_input": Json,"p_input_sha256": string,"p_organisation_id": string,"p_token_sha256": string,"p_user_id": string }; Returns: string
                           },
"lira_worker_card_take":
{ Args: { "p_arm_sha256": string,"p_card_id": string,"p_organisation_id": string,"p_token_sha256": string,"p_user_id": string }; Returns: Json
                           },
"list_import_managers":
{ Args: { "p_organisation_id": string }; Returns: {
              "email": string,"full_name": string,"membership_id": string
            }[]
                           },
"log_audit":
{ Args: { "p_action": string,"p_after"?: Json,"p_before"?: Json,"p_entity": string,"p_entity_id"?: string,"p_organisation_id": string,"p_reason"?: string }; Returns: string
                           },
"log_cost_entry":
{ Args: { "p_amount_kobo": string,"p_category_id": string,"p_description": string,"p_end_month"?: string,"p_entry_date": string,"p_organisation_id": string,"p_project_id"?: string,"p_rebillable"?: boolean,"p_schedule": string,"p_spread_months"?: number,"p_tag_id"?: string,"p_tag_kind": string }; Returns: Json
                           },
"log_incident":
{ Args: { "p_description": string,"p_kind_id": string,"p_occurred_at": string,"p_organisation_id": string,"p_severity": string,"p_site_id": string,"p_title": string }; Returns: string
                           },
"log_project_risk":
{ Args: { "p_description"?: string,"p_impact"?: string,"p_kind": string,"p_likelihood"?: string,"p_mitigation"?: string,"p_organisation_id": string,"p_owner_membership_id"?: string,"p_project_id": string,"p_severity"?: string,"p_title": string }; Returns: Json
                           },
"low_stock_digest_rows":
{ Args: Record<PropertyKey, never>; Returns: {
              "item_name": string,"keeper_user_id": string,"organisation_id": string,"store_id": string,"store_name": string,"today": string
            }[]
                           },
"make_contractor_batch":
{ Args: { "p_bank_format": string,"p_batch_id": string,"p_file_bytes": number,"p_file_sha256": string,"p_items": Json,"p_organisation_id": string }; Returns: Json
                           },
"make_payout_batch":
{ Args: { "p_bank_format": string,"p_batch_id": string,"p_file_bytes": number,"p_file_sha256": string,"p_items": Json,"p_not_uploaded"?: boolean,"p_organisation_id": string,"p_run_id": string,"p_void_reason"?: string }; Returns: Json
                           },
"make_payout_supplement":
{ Args: { "p_bank_format": string,"p_file_bytes": number,"p_file_sha256": string,"p_items": Json,"p_not_uploaded"?: boolean,"p_organisation_id": string,"p_run_id": string,"p_supplement_id": string,"p_void_reason"?: string }; Returns: Json
                           },
"make_supplier_batch":
{ Args: { "p_bank_format": string,"p_batch_id": string,"p_file_bytes": number,"p_file_sha256": string,"p_items": Json,"p_organisation_id": string }; Returns: Json
                           },
"manager_clock_link_email":
{ Args: { "p_link_id": string }; Returns: Json
                           },
"manager_clock_link_owner_notice":
{ Args: { "p_link_id": string }; Returns: Json
                           },
"manager_clock_link_state":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: Json
                           },
"mark_bank_verification_solo_notified":
{ Args: { "p_decision_id": string }; Returns: boolean
                           },
"mark_bank_verification_solo_reminded":
{ Args: { "p_decision_id": string }; Returns: boolean
                           },
"mark_checklist_task":
{ Args: { "p_mark": string,"p_note"?: string,"p_organisation_id": string,"p_task_id": string }; Returns: string
                           },
"mark_company_bank_approver_departure_notified":
{ Args: { "p_id": string }; Returns: undefined
                           },
"mark_contractor_batch_paid":
{ Args: { "p_batch_id": string,"p_organisation_id": string,"p_paid_on": string }; Returns: undefined
                           },
"mark_expense_paid_outside":
{ Args: { "p_claim_id": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"mark_morning_brief_seen":
{ Args: { "p_on": string,"p_organisation_id": string }; Returns: boolean
                           },
"mark_my_checklist_task":
{ Args: { "p_done": boolean,"p_organisation_id": string,"p_task_id": string }; Returns: undefined
                           },
"mark_paid_outside_file":
{ Args: { "p_item_id": string,"p_line_id"?: string,"p_organisation_id": string,"p_paid_on"?: string,"p_reason": string }; Returns: string
                           },
"mark_project_stage_done":
{ Args: { "p_note"?: string,"p_organisation_id": string,"p_phase_id": string,"p_project_id": string }; Returns: Json
                           },
"mark_role_grant_notice_recipient":
{ Args: { "p_id": string,"p_recipient": string }; Returns: undefined
                           },
"mark_role_grant_notice_sent":
{ Args: { "p_id": string }; Returns: undefined
                           },
"mark_solo_bank_reminder_sent":
{ Args: { "p_account_id": string,"p_hold_ends_at": string }; Returns: boolean
                           },
"mark_supplier_batch_paid":
{ Args: { "p_batch_id": string,"p_organisation_id": string,"p_paid_on": string }; Returns: undefined
                           },
"match_credit_refund":
{ Args: { "p_line_id": string,"p_organisation_id": string,"p_refund_id": string }; Returns: string
                           },
"match_inputs":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"membership_invite_lookup":
{ Args: { "p_token": string }; Returns: {
              "custom_role_name": string,"email": string,"expires_at": string,"invite_id": string,"invited_at": string,"inviter_name": string,"organisation_id": string,"organisation_name": string,"role": Database["public"]['Enums']["membership_role"],"state": string
            }[]
                           },
"morning_brief_state":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"move_project_phase":
{ Args: { "p_organisation_id": string,"p_phase_id": string,"p_up": boolean }; Returns: Json
                           },
"move_site_checkpoint":
{ Args: { "p_checkpoint_id": string,"p_direction": string,"p_organisation_id": string }; Returns: number
                           },
"my_announcements":
{ Args: Record<PropertyKey, never>; Returns: {
              "body": string,"ends_at": string,"id": string,"level": string,"starts_at": string,"title": string
            }[]
                           },
"my_attendance":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_branch_companies":
{ Args: Record<PropertyKey, never>; Returns: {
              "organisation_id": string,"organisation_name": string
            }[]
                           },
"my_break_days":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "break_minutes": number,"line_id": string
            }[]
                           },
"my_break_state":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_brief_pay_day":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"my_checklist":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_clock_context":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_company_hold":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"my_crew_context":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_documents":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_equipment":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_expense_claims":
{ Args: { "p_limit"?: number,"p_offset"?: number,"p_organisation_id": string }; Returns: Json
                           },
"my_expense_sites":
{ Args: { "p_organisation_id": string }; Returns: {
              "id": string,"name": string
            }[]
                           },
"my_expenses_waiting":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"my_google_sign_in_block":
{ Args: Record<PropertyKey, never>; Returns: {
              "blocked": boolean,"reason": string
            }[]
                           },
"my_id_card":
{ Args: { "p_organisation_id": string,"p_version": string }; Returns: {
              "card_id": string,"card_number": number,"department_name": string,"enabled": boolean,"full_name": string,"has_picture": boolean,"issued_on": string,"job_title": string,"notice_read_at": string,"notice_source": string,"photo_source": string,"staff_id": string,"stopped_kind": string,"valid_until": string,"works": boolean
            }[]
                           },
"my_incident_context":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_incident_photo_open":
{ Args: { "p_incident_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"my_leave_calendar":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: Json
                           },
"my_letter":
{ Args: { "p_letter_id": string,"p_organisation_id": string }; Returns: Json
                           },
"my_letters":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_line_manager":
{ Args: { "p_organisation_id": string }; Returns: {
              "has_line_manager": boolean,"name": string
            }[]
                           },
"my_login_blocked":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"my_manager_clock_links":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"my_paused_features":
{ Args: { "p_organisation_id": string }; Returns: (string)[]
                           },
"my_pay_estimate_inputs":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_payslip_explain":
{ Args: { "p_organisation_id": string,"p_payslip_id": string }; Returns: Json
                           },
"my_payslips":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_person_fields":
{ Args: { "p_organisation_id": string }; Returns: {
              "kind": string,"name": string,"value": string
            }[]
                           },
"my_profile_photo":
{ Args: { "p_organisation_id": string,"p_version": string }; Returns: {
              "notice_read_at": string,"removed_by_company_at": string,"removed_reason": string,"storage_path": string
            }[]
                           },
"my_project_names":
{ Args: { "p_organisation_id": string }; Returns: {
              "client_id": string,"id": string,"name": string
            }[]
                           },
"my_project_tasks":
{ Args: { "p_organisation_id": string }; Returns: {
              "as_worker": boolean,"checklist": Json,"done_at": string,"due_date": string,"notes": string,"phase_name": string,"priority": string,"project_id": string,"project_name": string,"start_date": string,"status": string,"task_id": string,"title": string,"waiting_on": number
            }[]
                           },
"my_published_shifts":
{ Args: { "p_from": string,"p_to": string }; Returns: {
              "assignment_id": string,"ends_at": string,"organisation_id": string,"post_name": string,"shift_date": string,"site_address": string,"site_landmark": string,"site_name": string,"starts_at": string
            }[]
                           },
"my_reportees":
{ Args: { "p_organisation_id": string }; Returns: {
              "category": Database["public"]['Enums']["worker_category"],"department_id": string,"department_name": string,"email": string,"employment_type": Database["public"]['Enums']["employment_type"],"end_date": string,"first_name": string,"id": string,"job_title": string,"last_name": string,"line_manager_membership_id": string,"line_manager_name": string,"line_manager_worker_id": string,"phone": string,"site_ids": (string)[],"site_names": (string)[],"staff_id": string,"start_date": string,"status": Database["public"]['Enums']["worker_status"],"supervisor_clock_in": boolean,"usual_work_days": (number)[]
            }[]
                           },
"my_shift_swaps":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_subscription_status":
{ Args: { "p_organisation_id": string }; Returns: {
              "plan_cancelled": boolean,"plan_code": string,"status": string,"status_since": string,"trial_ends_on": string
            }[]
                           },
"my_surveys":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"my_timesheet_days":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "can_dispute": boolean,"early_minutes": number,"ends_at": string,"exceptions": (string)[],"in_recorded_at": string,"last_correction_reason": string,"last_decision": string,"last_decision_reason": string,"late_minutes": number,"line_id": string,"ot_minutes": number,"out_recorded_at": string,"post_name": string,"scheduled_minutes": number,"site_name": string,"starts_at": string,"status": string,"work_date": string,"worked_minutes": number
            }[]
                           },
"my_two_step":
{ Args: Record<PropertyKey, never>; Returns: {
              "due_at": string,"email_confirmed": boolean,"is_on": boolean,"locked_until": string,"metalira_admin": boolean,"overdue": boolean,"passed": boolean,"required": boolean,"reset_due_at": string,"sees_pay": boolean
            }[]
                           },
"my_worker_incidents":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"no_show_nudge":
{ Args: { "p_assignment_id": string,"p_organisation_id": string }; Returns: Json
                           },
"offboarding_notice_days":
{ Args: { "p_notice_on": string,"p_probation_days": number,"p_start": string }; Returns: {
              "days": number,"months": number
            }[]
                           },
"offboarding_notice_ends_on":
{ Args: { "p_days": number,"p_notice_on": string }; Returns: string
                           },
"offboarding_pay_prefill":
{ Args: { "p_end_date": string,"p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"offboarding_preset_rows":
{ Args: Record<PropertyKey, never>; Returns: {
              "days": number,"from_months": number,"notice": string,"to_months": number
            }[]
                           },
"offboarding_reasons":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: {
              "category": string,"created_at": string,"end_date": string,"id": string,"notice_reason": string,"reason": string
            }[]
                           },
"offboarding_unworked_notice_days":
{ Args: { "p_days": number,"p_end": string,"p_notice_on": string }; Returns: number
                           },
"offer_counts":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"offer_facts":
{ Args: { "p_offer_id": string,"p_organisation_id": string }; Returns: Json
                           },
"offer_person_copy":
{ Args: { "p_checked": boolean,"p_offer_id": string,"p_organisation_id": string }; Returns: Json
                           },
"offer_preview":
{ Args: { "p_organisation_id": string,"p_person": Json,"p_template_id": string }; Returns: Json
                           },
"offer_shift":
{ Args: { "p_assignment_id": string,"p_kind": string,"p_organisation_id": string }; Returns: string
                           },
"offers_list":
{ Args: { "p_limit"?: number,"p_list": string,"p_offset"?: number,"p_organisation_id": string }; Returns: Json
                           },
"offers_to_finish":
{ Args: { "p_limit"?: number }; Returns: {
              "file": boolean,"offer_id": string,"organisation_id": string
            }[]
                           },
"office_rota_changes":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: {
              "site_name": string,"worker_name": string
            }[]
                           },
"office_rota_editors":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: {
              "full_name": string,"site_id": string,"site_name": string,"user_id": string
            }[]
                           },
"office_rota_what_if":
{ Args: { "p_organisation_id": string,"p_period_start": string,"p_site_id": string }; Returns: Json
                           },
"official_holidays_between":
{ Args: { "p_from": string,"p_to": string }; Returns: {
              "holiday_date": string,"id": string,"name": string,"scope": string,"source": string,"state_key": string
            }[]
                           },
"onboarding_attempt_allowed":
{ Args: { "p_keys": (string)[] }; Returns: boolean
                           },
"open_credit_note_document":
{ Args: { "p_credit_note_id": string,"p_organisation_id": string }; Returns: Json
                           },
"open_invoice_document":
{ Args: { "p_invoice_id": string,"p_organisation_id": string }; Returns: Json
                           },
"open_letter_file":
{ Args: { "p_letter_id": string,"p_organisation_id": string,"p_own"?: boolean,"p_which": string }; Returns: Json
                           },
"open_offer":
{ Args: { "p_address": string,"p_email": string,"p_link_id": string,"p_token_hash": string }; Returns: Json
                           },
"open_offer_file":
{ Args: { "p_offer_id": string,"p_organisation_id": string,"p_which": string }; Returns: Json
                           },
"open_payslip_document":
{ Args: { "p_organisation_id": string,"p_payslip_id": string }; Returns: Json
                           },
"open_probation_counts":
{ Args: { "p_from": string,"p_organisation_id": string,"p_today": string,"p_until": string }; Returns: {
              "before_window": number,"in_window": number,"later": number,"overdue": number
            }[]
                           },
"open_probations":
{ Args: { "p_limit": number,"p_organisation_id": string,"p_until": string }; Returns: {
              "ends_on": string,"first_name": string,"id": string,"job_title": string,"last_name": string,"months": number,"staff_id": string,"starts_on": string,"worker_id": string
            }[]
                           },
"open_receipt_document":
{ Args: { "p_organisation_id": string,"p_receipt_id": string }; Returns: Json
                           },
"open_survey":
{ Args: { "p_organisation_id": string,"p_survey_id": string }; Returns: number
                           },
"open_vat_withholding_proof_scan":
{ Args: { "p_id": string,"p_organisation_id": string }; Returns: Json
                           },
"open_wht_credit_note_scan":
{ Args: { "p_id": string,"p_organisation_id": string }; Returns: Json
                           },
"open_worker_document":
{ Args: { "p_document_id": string,"p_organisation_id": string,"p_own"?: boolean }; Returns: undefined
                           },
"opening_cv_room":
{ Args: { "p_opening_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"org_bank_account_as_of":
{ Args: { "p_at"?: string,"p_organisation_id": string }; Returns: {
              "account_name": string,"bank_account_enc": string,"bank_account_last4": string,"bank_name": string,"id": string,"in_force_from": string
            }[]
                           },
"org_bank_account_masked":
{ Args: { "p_organisation_id": string }; Returns: {
              "account_name": string,"bank_account_last4": string,"bank_name": string,"id": string,"in_force_from": string
            }[]
                           },
"org_chart":
{ Args: { "p_after"?: string,"p_limit"?: number,"p_organisation_id": string }; Returns: Json
                           },
"orphan_applicant_cv_objects":
{ Args: { "p_limit"?: number,"p_older_than_minutes"?: number }; Returns: string[]
                           },
"orphan_bank_verification_objects":
{ Args: { "p_limit"?: number,"p_older_than_minutes"?: number }; Returns: string[]
                           },
"orphan_certificate_objects":
{ Args: { "p_limit"?: number,"p_older_than_minutes"?: number }; Returns: string[]
                           },
"orphan_cost_evidence_objects":
{ Args: { "p_limit"?: number,"p_older_than_minutes"?: number }; Returns: string[]
                           },
"orphan_expense_receipt_objects":
{ Args: { "p_limit"?: number,"p_older_than_minutes"?: number }; Returns: string[]
                           },
"orphan_purchase_quote_objects":
{ Args: { "p_limit": number,"p_older_than_minutes": number }; Returns: string[]
                           },
"orphan_relief_proof_objects":
{ Args: { "p_limit"?: number,"p_older_than_minutes"?: number }; Returns: string[]
                           },
"orphan_set_off_agreement_objects":
{ Args: { "p_limit"?: number,"p_older_than_minutes"?: number }; Returns: string[]
                           },
"orphan_staff_document_objects":
{ Args: { "p_limit"?: number }; Returns: string[]
                           },
"orphan_statement_objects":
{ Args: { "p_limit"?: number,"p_older_than_minutes"?: number }; Returns: string[]
                           },
"orphan_statutory_receipt_objects":
{ Args: { "p_limit"?: number,"p_older_than_minutes"?: number }; Returns: string[]
                           },
"overhead_basis":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: Json
                           },
"password_sign_in_begin":
{ Args: { "p_email_key": string,"p_ip_key": string }; Returns: string
                           },
"password_sign_in_failed":
{ Args: { "p_attempt_id": string }; Returns: string
                           },
"password_sign_in_lock_notice":
{ Args: { "p_email": string,"p_lock_id": string }; Returns: {
              "locked_until": string,"organisation_id": string,"organisation_name": string,"owner_user_id": string
            }[]
                           },
"password_sign_in_succeeded":
{ Args: { "p_attempt_id": string }; Returns: undefined
                           },
"pay_grade_change_people":
{ Args: { "p_change_id": string,"p_organisation_id": string }; Returns: Json
                           },
"pay_rate_earliest_start":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"pay_review_people_view":
{ Args: { "p_organisation_id": string,"p_review_id": string }; Returns: Json
                           },
"pay_settled_people":
{ Args: { "p_end": string,"p_organisation_id": string,"p_start": string }; Returns: Json
                           },
"payout_file_download":
{ Args: { "p_batch_id": string,"p_organisation_id": string,"p_reason"?: string }; Returns: string
                           },
"payout_file_downloads":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: {
              "actor_id": string,"batch_id": string,"downloaded_at": string
            }[]
                           },
"payout_match_candidates":
{ Args: { "p_organisation_id": string }; Returns: {
              "amount_kobo": string,"basis": string,"file_id": string,"item_count": number,"made_on": string,"off_cycle": boolean,"period_end": string,"run_id": string,"staff_id": string,"target_id": string,"worker_name": string
            }[]
                           },
"payout_match_candidates_document":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"payout_plan":
{ Args: { "p_organisation_id": string,"p_run_id": string,"p_with_ciphertext"?: boolean }; Returns: {
              "account_name": string,"acknowledged_code": string,"bank_account_enc": string,"bank_account_last4": string,"bank_code": string,"bank_code_from_name": boolean,"bank_detail_change_id": string,"bank_name": string,"in_hold": boolean,"net_kobo": string,"on_file": boolean,"payslip_id": string,"staff_id": string,"worker_id": string,"worker_name": string
            }[]
                           },
"payout_plan_document":
{ Args: { "p_organisation_id": string,"p_run_id": string,"p_with_ciphertext"?: boolean }; Returns: Json
                           },
"payout_supplement_download":
{ Args: { "p_organisation_id": string,"p_reason"?: string,"p_supplement_id": string }; Returns: string
                           },
"payout_supplement_downloads":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: {
              "actor_id": string,"downloaded_at": string,"supplement_id": string
            }[]
                           },
"payout_supplement_plan":
{ Args: { "p_organisation_id": string,"p_run_id": string,"p_with_ciphertext"?: boolean }; Returns: {
              "account_name": string,"bank_account_enc": string,"bank_account_last4": string,"bank_code": string,"bank_code_from_name": boolean,"bank_detail_change_id": string,"bank_name": string,"in_hold": boolean,"left_out_reason": string,"net_kobo": string,"on_file": boolean,"original_item_id": string,"payslip_id": string,"ready": boolean,"staff_id": string,"worker_id": string,"worker_name": string
            }[]
                           },
"payout_supplement_plan_document":
{ Args: { "p_organisation_id": string,"p_run_id": string,"p_with_ciphertext"?: boolean }; Returns: Json
                           },
"payroll_brought_back":
{ Args: { "p_organisation_id": string,"p_period_start": string,"p_run_id"?: string }; Returns: Json
                           },
"payroll_clock":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"payroll_expense_claims":
{ Args: { "p_organisation_id": string,"p_run_id"?: string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"payroll_files_due":
{ Args: { "p_limit"?: number,"p_organisation_id"?: string }; Returns: {
              "organisation_id": string,"path": string,"reason": string
            }[]
                           },
"payroll_final_pay_prefill":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: Json
                           },
"payroll_inputs":
{ Args: { "p_organisation_id": string,"p_period_start": string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"payroll_instalments_not_carried":
{ Args: { "p_organisation_id": string }; Returns: {
              "amount_kobo": string,"at": string,"instalment": number,"of_count": number,"paid_by_run_id": string,"regular_run_id": string,"series_id": string,"worker_id": string
            }[]
                           },
"payroll_leave_corrections":
{ Args: { "p_organisation_id": string,"p_period_start": string,"p_run_id"?: string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"payroll_leave_days":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: Json
                           },
"payroll_left_out":
{ Args: { "p_organisation_id": string,"p_period_start": string,"p_run_id"?: string }; Returns: Json
                           },
"payroll_nothing_due_people":
{ Args: { "p_organisation_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"payroll_paid_after_leaving":
{ Args: { "p_before": string,"p_organisation_id": string,"p_run_id"?: string }; Returns: Json
                           },
"payroll_period":
{ Args: { "p_date": string,"p_organisation_id": string }; Returns: {
              "pay_date": string,"period_end": string,"period_start": string
            }[]
                           },
"payroll_reversal_blocker":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: string
                           },
"payroll_rotation_days":
{ Args: { "p_organisation_id": string,"p_period_start": string,"p_run_id"?: string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"payroll_run_deciders":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: {
              "barred": boolean,"step": string,"user_id": string
            }[]
                           },
"payroll_run_finishable":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: string
                           },
"payroll_run_has_own_pay":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: boolean
                           },
"payroll_run_inputs":
{ Args: { "p_organisation_id": string,"p_period_start": string,"p_run_id": string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"payroll_run_notice_approvers":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: {
              "user_id": string
            }[]
                           },
"payroll_tax_context":
{ Args: { "p_organisation_id": string,"p_pay_date": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"payslip_pdf_views":
{ Args: { "p_organisation_id": string,"p_payslip_ids"?: (string)[],"p_run_id": string }; Returns: Json
                           },
"people_photos":
{ Args: { "p_membership_ids"?: (string)[],"p_organisation_id": string,"p_worker_ids"?: (string)[] }; Returns: {
              "membership_id": string,"storage_path": string,"worker_id": string
            }[]
                           },
"person_attendance":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: {
              "from_date": string,"off": boolean,"source": string,"source_id": string
            }[]
                           },
"person_checklists":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: Json
                           },
"person_documents":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: Json
                           },
"person_equipment":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: Json
                           },
"person_field_current":
{ Args: { "p_field_ids"?: (string)[],"p_organisation_id": string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"person_open_fields":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: {
              "name": string,"value": string
            }[]
                           },
"phone_alert_choose":
{ Args: { "p_brief"?: boolean,"p_days"?: (number)[],"p_from"?: string,"p_organisation_id": string,"p_show_names": boolean,"p_to"?: string }; Returns: undefined
                           },
"phone_alert_claim_briefs":
{ Args: { "p_key_id": string,"p_people"?: number }; Returns: {
              "app": string,"auth": string,"company_name": string,"device_id": string,"endpoint": string,"organisation_id": string,"owner_mark": string,"p256dh": string,"user_id": string
            }[]
                           },
"phone_alert_claim_chat":
{ Args: { "p_key_id": string,"p_message_id": string,"p_people"?: number }; Returns: {
              "about": string,"app": string,"auth": string,"chat_title": string,"company_name": string,"conversation_id": string,"device_id": string,"direct": boolean,"endpoint": string,"owner_mark": string,"p256dh": string,"sender_name": string,"show_names": boolean,"urgent": boolean,"user_id": string
            }[]
                           },
"phone_alert_forget":
{ Args: { "p_endpoint"?: string,"p_organisation_id": string }; Returns: number
                           },
"phone_alert_result":
{ Args: { "p_failed": (string)[],"p_failed_in"?: (string)[],"p_gone": (string)[],"p_message_id"?: string }; Returns: undefined
                           },
"phone_alert_save":
{ Args: { "p_app": string,"p_auth": string,"p_endpoint": string,"p_key_id": string,"p_organisation_id": string,"p_p256dh": string }; Returns: string
                           },
"phone_alert_state":
{ Args: { "p_endpoint"?: string,"p_key_id": string,"p_organisation_id": string }; Returns: Json
                           },
"phone_alert_tidy":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"platform_admin_actions_list":
{ Args: { "p_before"?: number,"p_limit"?: number }; Returns: {
              "action": string,"actor_email": string,"actor_user_id": string,"after": Json,"before": Json,"created_at": string,"id": number,"reason": string,"subject_organisation_id": string,"target": string,"target_user_id": string
            }[]
                           },
"platform_admin_activation":
{ Args: { "p_company_id"?: string,"p_months"?: number }; Returns: Json
                           },
"platform_admin_add":
{ Args: { "p_email": string,"p_role": string }; Returns: Json
                           },
"platform_admin_add_label":
{ Args: { "p_kind": string,"p_organisation_id": string,"p_text"?: string }; Returns: string
                           },
"platform_admin_add_note":
{ Args: { "p_body": string,"p_organisation_id": string }; Returns: number
                           },
"platform_admin_announcement_post":
{ Args: { "p_audience": string,"p_body": string,"p_ends_at"?: string,"p_level": string,"p_organisation_ids"?: (string)[],"p_starts_at"?: string,"p_title": string }; Returns: string
                           },
"platform_admin_announcement_withdraw":
{ Args: { "p_id": string }; Returns: undefined
                           },
"platform_admin_announcements_list":
{ Args: Record<PropertyKey, never>; Returns: {
              "audience": string,"body": string,"companies": Json,"created_at": string,"created_by_email": string,"ends_at": string,"id": string,"level": string,"starts_at": string,"state": string,"title": string,"withdrawn_at": string,"withdrawn_by_email": string
            }[]
                           },
"platform_admin_ban":
{ Args: { "p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"platform_admin_ban_requests_list":
{ Args: { "p_organisation_id"?: string }; Returns: {
              "can_confirm": boolean,"expires_at": string,"id": string,"mine": boolean,"organisation_id": string,"organisation_name": string,"reason": string,"requested_at": string,"requested_by_email": string
            }[]
                           },
"platform_admin_cancel":
{ Args: { "p_request_id": string }; Returns: undefined
                           },
"platform_admin_change_role":
{ Args: { "p_role": string,"p_user_id": string }; Returns: Json
                           },
"platform_admin_chat_files":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"platform_admin_chat_groups_health":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"platform_admin_clear_devices":
{ Args: { "p_reason": string,"p_user_id": string }; Returns: number
                           },
"platform_admin_company_flags":
{ Args: { "p_ids": (string)[] }; Returns: {
              "hold": string,"labels": (string)[],"organisation_id": string
            }[]
                           },
"platform_admin_confirm":
{ Args: { "p_request_id": string }; Returns: Json
                           },
"platform_admin_credit_invoice":
{ Args: { "p_invoice_number": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"platform_admin_customer":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"platform_admin_customers":
{ Args: { "p_after_id"?: string,"p_after_name"?: string,"p_at_risk"?: boolean,"p_business_type"?: string,"p_limit"?: number,"p_plan"?: string,"p_search"?: string,"p_status"?: string }; Returns: {
              "active_workers": number,"business_type": string,"chosen_plan_code": string,"clock_ins_7": number,"clock_ins_prev_28": number,"closing": boolean,"created_at": string,"cycle": string,"invoices_posted_30": number,"is_mine": boolean,"last_clock_in_at": string,"last_sign_in_at": string,"manager_actions_7": number,"manager_actions_prev_28": number,"managers": number,"managers_active_7": number,"managers_signed_in_30": number,"managers_signed_in_7": number,"name": string,"organisation_id": string,"owners": number,"payroll_runs_30": number,"period_end": string,"plan_code": string,"status": string,"today": string,"trial_ends_on": string
            }[]
                           },
"platform_admin_customers_export_begin":
{ Args: { "p_filters"?: Json }; Returns: undefined
                           },
"platform_admin_extend_trial":
{ Args: { "p_days": number,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"platform_admin_feature_kills":
{ Args: { "p_organisation_id"?: string }; Returns: {
              "feature": string,"paused": boolean,"paused_for_all": boolean,"reason": string,"set_at": string,"set_by_email": string
            }[]
                           },
"platform_admin_invite_accept":
{ Args: { "p_token_hash": string }; Returns: string
                           },
"platform_admin_invite_cancel":
{ Args: { "p_invite_id": string }; Returns: undefined
                           },
"platform_admin_invite_issue":
{ Args: { "p_invite_id": string,"p_token_hash": string }; Returns: {
              "email": string,"expires_at": string,"login_user_id": string,"role": string
            }[]
                           },
"platform_admin_invite_lookup":
{ Args: { "p_token_hash": string }; Returns: {
              "email": string,"expires_at": string,"has_login": boolean,"role": string,"worker_login": boolean
            }[]
                           },
"platform_admin_invite_resend":
{ Args: { "p_invite_id": string }; Returns: undefined
                           },
"platform_admin_invites_list":
{ Args: Record<PropertyKey, never>; Returns: {
              "created_at": string,"email": string,"expires_at": string,"id": string,"invited_by_email": string,"issue_due": boolean,"issued_at": string,"live": boolean,"role": string,"sends": number
            }[]
                           },
"platform_admin_lift_hold":
{ Args: { "p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"platform_admin_log_factor_reset":
{ Args: { "p_factors": number,"p_reason": string,"p_user": string }; Returns: undefined
                           },
"platform_admin_maintenance_history":
{ Args: Record<PropertyKey, never>; Returns: {
              "active": boolean,"ends_at": string,"message": string,"set_at": string,"set_by_email": string
            }[]
                           },
"platform_admin_me":
{ Args: Record<PropertyKey, never>; Returns: string
                           },
"platform_admin_mfa_failed":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"platform_admin_mfa_lock_notices":
{ Args: Record<PropertyKey, never>; Returns: {
              "lock_id": string,"locked_email": string,"locked_until": string,"owner_email": string
            }[]
                           },
"platform_admin_mfa_locked":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"platform_admin_mfa_passed":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"platform_admin_overview":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"platform_admin_owner_invite_resend":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"platform_admin_payments_to_review":
{ Args: Record<PropertyKey, never>; Returns: {
              "amount_kobo": string,"currency": string,"id": string,"invoice_number": string,"organisation_id": string,"organisation_name": string,"outcome": string,"provider_env": string,"recorded_at": string,"transaction_reference": string
            }[]
                           },
"platform_admin_provision_company":
{ Args: { "p_business_type": string,"p_committed_workers"?: number,"p_cycle"?: string,"p_modules"?: (string)[],"p_name": string,"p_owner_email": string,"p_owner_name": string,"p_plan_code"?: string,"p_test"?: boolean,"p_trial_days"?: number }; Returns: Json
                           },
"platform_admin_record_sign_in":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"platform_admin_remove":
{ Args: { "p_user_id": string }; Returns: Json
                           },
"platform_admin_remove_label":
{ Args: { "p_label_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"platform_admin_requests_list":
{ Args: Record<PropertyKey, never>; Returns: {
              "can_confirm": boolean,"expires_at": string,"id": string,"kind": string,"mine": boolean,"requested_at": string,"requested_by_email": string,"role": string,"role_now": string,"target_email": string,"target_user_id": string
            }[]
                           },
"platform_admin_review_payment":
{ Args: { "p_note": string,"p_unapplied_payment_id": string }; Returns: undefined
                           },
"platform_admin_set_discount":
{ Args: { "p_bps": number,"p_organisation_id": string,"p_reason": string }; Returns: number
                           },
"platform_admin_set_feature":
{ Args: { "p_feature": string,"p_killed": boolean,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"platform_admin_set_maintenance":
{ Args: { "p_active": boolean,"p_ends_at"?: string,"p_message"?: string }; Returns: Json
                           },
"platform_admin_set_module":
{ Args: { "p_enabled": boolean,"p_module": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"platform_admin_set_plan":
{ Args: { "p_committed_workers": number,"p_cycle": string,"p_organisation_id": string,"p_plan_code": string,"p_reason": string }; Returns: Json
                           },
"platform_admin_support_find":
{ Args: { "p_organisation_id": string,"p_query": string }; Returns: Json
                           },
"platform_admin_support_problems":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"platform_admin_support_resend_manager_invite":
{ Args: { "p_invite_id": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"platform_admin_support_resend_worker_invite":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_worker_id": string }; Returns: Json
                           },
"platform_admin_support_reset_link":
{ Args: { "p_dry_run"?: boolean,"p_organisation_id": string,"p_reason": string,"p_user_id": string }; Returns: Json
                           },
"platform_admin_support_sign_out":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_user_id": string }; Returns: Json
                           },
"platform_admin_support_two_step_start":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_user_id": string }; Returns: Json
                           },
"platform_admin_support_unlock_pin":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_worker_id": string }; Returns: string
                           },
"platform_admin_support_unlock_sign_in":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_user_id": string }; Returns: Json
                           },
"platform_admin_suspend":
{ Args: { "p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"platform_admin_system_health":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"platform_admins_list":
{ Args: Record<PropertyKey, never>; Returns: {
              "added_at": string,"added_by_email": string,"email": string,"full_name": string,"is_me": boolean,"role": string,"user_id": string
            }[]
                           },
"platform_job_run_finish":
{ Args: { "p_http_status": number,"p_id": string,"p_ok": boolean,"p_summary": Json }; Returns: undefined
                           },
"platform_job_run_start":
{ Args: { "p_job": string }; Returns: string
                           },
"platform_login_blocked":
{ Args: { "p_user_id": string }; Returns: boolean
                           },
"platform_maintenance_state":
{ Args: Record<PropertyKey, never>; Returns: {
              "active": boolean,"ends_at": string,"message": string
            }[]
                           },
"platform_owner_invite_issue":
{ Args: { "p_invite_id": string,"p_token_hash": string }; Returns: {
              "email": string,"expires_at": string,"organisation_name": string
            }[]
                           },
"platform_support_invite_commit":
{ Args: { "p_link_id": string }; Returns: undefined
                           },
"platform_support_invite_issue":
{ Args: { "p_link_id": string,"p_token_hash": string }; Returns: Json
                           },
"platform_support_password_link_failed":
{ Args: { "p_log_id": number }; Returns: undefined
                           },
"post_credit_note":
{ Args: { "p_expected_outstanding_kobo": string,"p_expected_total_kobo": string,"p_invoice_id": string,"p_lines": Json,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"post_invoice":
{ Args: { "p_actor": string,"p_inputs_sha256": string,"p_invoice_id": string,"p_issue_date": string,"p_organisation_id": string,"p_terms_days": number }; Returns: Json
                           },
"post_open_shift":
{ Args: { "p_date": string,"p_organisation_id": string,"p_post_id": string }; Returns: string
                           },
"post_stock_count":
{ Args: { "p_counted_on": string,"p_lines": Json,"p_note"?: string,"p_organisation_id": string,"p_store_id": string }; Returns: Json
                           },
"preview_pay_review":
{ Args: { "p_amount_kobo"?: number,"p_from": string,"p_group_id"?: string,"p_method": string,"p_organisation_id": string,"p_percent_bps"?: number,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"preview_statement_import":
{ Args: { "p_account_id": string,"p_lines": Json,"p_organisation_id": string,"p_sha256": string }; Returns: Json
                           },
"preview_timesheet_clock_times":
{ Args: { "p_in_at": string,"p_line_id": string,"p_organisation_id": string,"p_out_at": string,"p_reason": string }; Returns: Json
                           },
"preview_timesheet_correction":
{ Args: { "p_corrected_at"?: string,"p_kind": string,"p_line_id": string,"p_minutes"?: number,"p_organisation_id": string,"p_ot_minutes"?: number,"p_punch_id"?: string,"p_reason": string }; Returns: Json
                           },
"probation_decision_notes":
{ Args: { "p_organisation_id": string,"p_probation_ids": (string)[] }; Returns: {
              "id": string,"note": string,"probation_id": string
            }[]
                           },
"probation_reminders_due":
{ Args: { "p_limit": number }; Returns: {
              "ends_on": string,"first_name": string,"last_name": string,"organisation_id": string,"probation_id": string,"staff_id": string,"starts_on": string,"worker_id": string
            }[]
                           },
"profile_photo_files_deleted":
{ Args: { "p_photo_ids": (string)[] }; Returns: undefined
                           },
"project_budget":
{ Args: { "p_as_of"?: string,"p_organisation_id": string,"p_project_id": string }; Returns: Json
                           },
"project_kpi_overview":
{ Args: { "p_organisation_id": string,"p_project_id": string }; Returns: Json
                           },
"project_kpi_red_notice":
{ Args: { "p_measurement_id": string,"p_organisation_id": string }; Returns: Json
                           },
"project_people":
{ Args: { "p_organisation_id": string }; Returns: {
              "full_name": string,"membership_id": string,"runs_projects": boolean
            }[]
                           },
"project_phase_review_overview":
{ Args: { "p_organisation_id": string,"p_project_id": string }; Returns: Json
                           },
"project_review_link_attempt_allowed":
{ Args: { "p_keys": (string)[] }; Returns: boolean
                           },
"project_review_link_lookup":
{ Args: { "p_token_id": string }; Returns: {
              "amount_kobo": string,"currency": string,"note": string,"organisation_name": string,"phase_name": string,"project_name": string,"state": string,"token_hash": string
            }[]
                           },
"project_risk_log":
{ Args: { "p_organisation_id": string,"p_project_id": string }; Returns: Json
                           },
"project_risk_owner_ids":
{ Args: { "p_organisation_id": string,"p_project_id": string }; Returns: string[]
                           },
"project_scope_change_notice":
{ Args: { "p_change_id": string,"p_event": string,"p_organisation_id": string }; Returns: Json
                           },
"project_scope_history":
{ Args: { "p_organisation_id": string,"p_project_id": string }; Returns: Json
                           },
"project_stage_billing":
{ Args: { "p_organisation_id": string,"p_project_id": string }; Returns: Json
                           },
"project_task_totals":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"project_task_workers":
{ Args: { "p_organisation_id": string }; Returns: {
              "full_name": string,"staff_id": string,"worker_id": string,"working": boolean
            }[]
                           },
"project_totals":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"project_work_summary":
{ Args: { "p_organisation_id": string,"p_project_id": string }; Returns: Json
                           },
"propose_goal":
{ Args: { "p_description"?: string,"p_due_on": string,"p_organisation_id": string,"p_title": string }; Returns: string
                           },
"propose_pay_grade_change":
{ Args: { "p_from": string,"p_grade_id": string,"p_organisation_id": string,"p_rate": Json,"p_step": number }; Returns: string
                           },
"propose_pay_review":
{ Args: { "p_amount_kobo"?: number,"p_from": string,"p_method": string,"p_organisation_id": string,"p_percent_bps"?: number,"p_title": string,"p_worker_ids": (string)[] }; Returns: string
                           },
"prune_applicant_tries":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"prune_bank_verification_uploads":
{ Args: { "p_older_than_minutes"?: number }; Returns: number
                           },
"prune_cost_evidence_uploads":
{ Args: { "p_older_than_minutes"?: number }; Returns: number
                           },
"public_job_opening":
{ Args: { "p_code": string }; Returns: Json
                           },
"publish_roster":
{ Args: { "p_dry_run"?: boolean,"p_organisation_id": string,"p_site_id": string,"p_week_start": string }; Returns: Json
                           },
"punch_locations":
{ Args: { "p_organisation_id": string,"p_punch_ids": (string)[] }; Returns: {
              "accuracy_m": number,"latitude": number,"longitude": number,"punch_id": string
            }[]
                           },
"punch_photo_orphans":
{ Args: { "p_limit"?: number }; Returns: string[]
                           },
"punch_selfies_due":
{ Args: { "p_limit"?: number }; Returns: {
              "punch_id": string,"selfie_path": string
            }[]
                           },
"purchase_list":
{ Args: { "p_filter"?: string,"p_limit"?: number,"p_offset"?: number,"p_organisation_id": string,"p_request_id"?: string }; Returns: Json
                           },
"purchase_quote_path":
{ Args: { "p_organisation_id": string,"p_request_id": string }; Returns: string
                           },
"purchase_state":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"purchases_to_decide":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"purge_job_applicants":
{ Args: { "p_limit"?: number }; Returns: Json
                           },
"raise_project_scope_change":
{ Args: { "p_acceptance_criteria"?: string,"p_base_version_id": string,"p_deliverables": string,"p_impact": string,"p_in_scope"?: string,"p_organisation_id": string,"p_out_of_scope"?: string,"p_project_id": string,"p_reason": string,"p_summary": string }; Returns: Json
                           },
"raise_staff_query":
{ Args: { "p_body": string,"p_kind": string,"p_organisation_id": string,"p_reply_by": string,"p_subject": string,"p_worker_id": string }; Returns: string
                           },
"rate_card_earliest_start":
{ Args: { "p_contract_id": string,"p_organisation_id": string }; Returns: string
                           },
"rates_waiting":
{ Args: { "p_contract_id": string,"p_organisation_id": string }; Returns: Json
                           },
"read_id_card_notice":
{ Args: { "p_organisation_id": string,"p_version": string }; Returns: undefined
                           },
"read_profile_photo_notice":
{ Args: { "p_organisation_id": string,"p_version": string }; Returns: undefined
                           },
"rebillable_cost_inputs":
{ Args: { "p_contract_id"?: string,"p_invoice_id"?: string,"p_organisation_id": string,"p_up_to"?: string }; Returns: Json
                           },
"record_app_notice_reading":
{ Args: { "p_notice_version": string,"p_organisation_id": string }; Returns: string
                           },
"record_bank_verification":
{ Args: { "p_account_id": string,"p_actor": string,"p_business_type": string,"p_company_match": string,"p_document_company_match": string,"p_document_match": string,"p_document_name": string,"p_files": Json,"p_lookup_account_name": string,"p_lookup_source": string,"p_lookup_status": string,"p_note": string,"p_organisation_id": string }; Returns: string
                           },
"record_break":
{ Args: { "p_client_event_id": string,"p_device_time": string,"p_elapsed_ms"?: number,"p_expected_organisation_id": string,"p_expected_worker_id": string,"p_kind": string,"p_sent_device_time"?: string,"p_took": boolean }; Returns: Json
                           },
"record_certificate_file":
{ Args: { "p_actor": string,"p_file_ext": string,"p_file_id": string,"p_file_name": string,"p_organisation_id": string,"p_sha256": string,"p_size_bytes": number,"p_worker_id": string }; Returns: string
                           },
"record_checkpoint_scan":
{ Args: { "p_accuracy_m": number,"p_client_event_id": string,"p_device_time": string,"p_elapsed_ms": number,"p_expected_organisation_id": string,"p_expected_worker_id": string,"p_latitude": number,"p_longitude": number,"p_queued_offline"?: boolean,"p_sent_device_time": string,"p_token": string }; Returns: Json
                           },
"record_contractor_bounce":
{ Args: { "p_organisation_id": string,"p_payment_id": string,"p_reason": string }; Returns: undefined
                           },
"record_cost_entry_with_evidence":
{ Args: { "p_actor": string,"p_amount_kobo": string,"p_category_id": string,"p_description": string,"p_end_month"?: string,"p_entry_date": string,"p_file_ext": string,"p_file_id": string,"p_file_name": string,"p_organisation_id": string,"p_project_id"?: string,"p_rebillable"?: boolean,"p_schedule": string,"p_sha256": string,"p_size_bytes": number,"p_spread_months"?: number,"p_tag_id"?: string,"p_tag_kind": string }; Returns: Json
                           },
"record_credit_note_document":
{ Args: { "p_actor": string,"p_credit_note_id": string,"p_organisation_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: string
                           },
"record_credit_refund":
{ Args: { "p_amount_kobo": string,"p_client_id": string,"p_organisation_id": string,"p_paid_on": string,"p_reason"?: string,"p_reference": string }; Returns: string
                           },
"record_crew_punch":
{ Args: { "p_accuracy_m": number,"p_client_batch_id": string,"p_client_event_ids": (string)[],"p_device_time": string,"p_elapsed_ms": number,"p_expected_actor_id": string,"p_expected_organisation_id": string,"p_has_photo": boolean,"p_kind": string,"p_latitude": number,"p_longitude": number,"p_sent_device_time": string,"p_site_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"record_crew_punch_on_site":
{ Args: { "p_accuracy_m": number,"p_client_batch_id": string,"p_client_event_ids": (string)[],"p_device_time": string,"p_latitude": number,"p_longitude": number,"p_organisation_id": string,"p_site_id": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"record_equipment":
{ Args: { "p_action": string,"p_condition"?: string,"p_happened_on"?: string,"p_items": Json,"p_organisation_id": string,"p_reason"?: string,"p_request_id": string,"p_site_id"?: string,"p_worker_id"?: string }; Returns: Json
                           },
"record_goal_progress":
{ Args: { "p_goal_id": string,"p_note"?: string,"p_organisation_id": string,"p_progress": number }; Returns: undefined
                           },
"record_hand_payment":
{ Args: { "p_allocations": Json,"p_client_id": string,"p_different_lines"?: (string)[],"p_different_payments"?: (string)[],"p_method": string,"p_note"?: string,"p_organisation_id": string,"p_paid_on": string }; Returns: string
                           },
"record_id_card_notice_given":
{ Args: { "p_organisation_id": string,"p_version": string,"p_worker_id": string }; Returns: undefined
                           },
"record_invoice_document":
{ Args: { "p_actor": string,"p_invoice_id": string,"p_organisation_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: string
                           },
"record_job":
{ Args: { "p_band": string,"p_contract_id": string,"p_description": string,"p_organisation_id": string,"p_quantity": number,"p_role": string,"p_site_id": string,"p_work_date": string,"p_worker_id"?: string }; Returns: Json
                           },
"record_letter_check":
{ Args: { "p_checked_with": string,"p_letter_id": string,"p_organisation_id": string,"p_session_id": string,"p_user_id": string }; Returns: undefined
                           },
"record_letter_pdf":
{ Args: { "p_letter_id": string,"p_organisation_id": string,"p_sha256": string,"p_size_bytes": number,"p_which": string }; Returns: string
                           },
"record_match_proposals":
{ Args: { "p_organisation_id": string,"p_proposals": Json }; Returns: number
                           },
"record_offer_delivery":
{ Args: { "p_delivery": string,"p_link_id": string }; Returns: undefined
                           },
"record_offer_pdf":
{ Args: { "p_offer_id": string,"p_sha256": string,"p_size_bytes": number,"p_which": string }; Returns: string
                           },
"record_payroll_approval_check":
{ Args: { "p_actor": string,"p_inputs_sha256": string,"p_organisation_id": string,"p_read_started_at": string,"p_run_id": string }; Returns: Json
                           },
"record_payroll_file_sweep":
{ Args: { "p_organisation_id": string,"p_paths": (string)[] }; Returns: string
                           },
"record_payroll_opening_balance":
{ Args: { "p_as_of_month": string,"p_chargeable_kobo": string,"p_gross_kobo": string,"p_organisation_id": string,"p_paye_kobo": string,"p_pension_kobo": string,"p_reason": string,"p_supersedes_id"?: string,"p_tax_year": number,"p_worker_id": string }; Returns: string
                           },
"record_payroll_relief_proof":
{ Args: { "p_actor": string,"p_declaration_id": string,"p_document_kind": string,"p_file_ext": string,"p_organisation_id": string,"p_proof_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: string
                           },
"record_payslip_document":
{ Args: { "p_actor": string,"p_organisation_id": string,"p_payslip_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: string
                           },
"record_project_kpi_measurement":
{ Args: { "p_corrects_id"?: string,"p_kpi_id": string,"p_measured_on": string,"p_note"?: string,"p_organisation_id": string,"p_value": string }; Returns: Json
                           },
"record_public_application":
{ Args: { "p_code": string,"p_email"?: string,"p_file_id"?: string,"p_file_name"?: string,"p_first_name": string,"p_last_name": string,"p_notice_version": string,"p_phone"?: string,"p_sha256"?: string,"p_size_bytes"?: number,"p_summary"?: string }; Returns: string
                           },
"record_punch":
{ Args: { "p_accuracy_m": number,"p_client_event_id": string,"p_device_time": string,"p_elapsed_ms": number,"p_expected_organisation_id": string,"p_expected_worker_id": string,"p_has_selfie": boolean,"p_kind": string,"p_latitude": number,"p_longitude": number,"p_outside_note": string,"p_outside_reason": string,"p_sent_device_time": string,"p_site_id": string }; Returns: Json
                           },
"record_receipt_document":
{ Args: { "p_actor": string,"p_organisation_id": string,"p_receipt_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: string
                           },
"record_receipt_off_read_only":
{ Args: { "p_organisation_id": string,"p_receipt_id": string }; Returns: boolean
                           },
"record_remittance_offset":
{ Args: { "p_amount_kobo": string,"p_note": string,"p_organisation_id": string,"p_payment_id": string,"p_target_remittance_id": string }; Returns: string
                           },
"record_remittance_refund":
{ Args: { "p_amount_kobo": string,"p_organisation_id": string,"p_payment_id": string,"p_receipt_id": string,"p_received_on": string,"p_reference"?: string }; Returns: string
                           },
"record_set_off_agreement":
{ Args: { "p_actor": string,"p_amount_kobo": string,"p_description": string,"p_file_ext": string,"p_file_id": string,"p_file_name": string,"p_kind": string,"p_late_reason": string,"p_organisation_id": string,"p_series_id": string,"p_sha256": string,"p_signed_on": string,"p_size_bytes": number,"p_worker_id": string }; Returns: string
                           },
"record_small_business_declaration":
{ Args: { "p_fixed_assets_within_limit": boolean,"p_no_professional_services": boolean,"p_organisation_id": string,"p_turnover_within_limit": boolean }; Returns: Json
                           },
"record_statement_import":
{ Args: { "p_account_id": string,"p_actor": string,"p_file_ext": string,"p_format": Json,"p_import_id": string,"p_lines": Json,"p_organisation_id": string,"p_sha256": string,"p_size_bytes": number,"p_summary": Json }; Returns: Json
                           },
"record_statutory_payment":
{ Args: { "p_amount_differs"?: boolean,"p_organisation_id": string,"p_paid_amount_kobo": string,"p_paid_on": string,"p_receipt_id": string,"p_reference": string,"p_remittance_id": string }; Returns: string
                           },
"record_statutory_receipt":
{ Args: { "p_actor": string,"p_file_ext": string,"p_organisation_id": string,"p_receipt_id": string,"p_remittance_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: string
                           },
"record_stock_movement":
{ Args: { "p_item_id": string,"p_kind": string,"p_movement_date": string,"p_organisation_id": string,"p_override"?: boolean,"p_project_id"?: string,"p_qty_milli": string,"p_reason"?: string,"p_site_id"?: string,"p_store_id": string,"p_supplier"?: string,"p_to_store_id"?: string,"p_total_kobo"?: string }; Returns: Json
                           },
"record_subscription_payment":
{ Args: { "p_amount_kobo": number,"p_currency": string,"p_method"?: string,"p_paid_at"?: string,"p_payment_reference": string,"p_provider": string,"p_provider_env": string,"p_status": string,"p_transaction_reference": string }; Returns: {
              "invoice_id": string,"organisation_id": string,"outcome": string,"payment_id": string
            }[]
                           },
"record_supplier_bounce":
{ Args: { "p_organisation_id": string,"p_payment_id": string,"p_reason": string }; Returns: undefined
                           },
"record_tablet_punch":
{ Args: { "p_accuracy_m"?: number,"p_auth_user_id": string,"p_client_event_id": string,"p_device_id": string,"p_device_time": string,"p_elapsed_ms": number,"p_has_selfie"?: boolean,"p_kind": string,"p_latitude"?: number,"p_location_notice": string,"p_longitude"?: number,"p_secret_hash": string,"p_selfie_notice": string,"p_sent_device_time": string,"p_worker_id": string }; Returns: Json
                           },
"record_vat_withholding_proof":
{ Args: { "p_allocation_ids": (string)[],"p_amount_kobo": string,"p_client_id": string,"p_id": string,"p_issued_on": string,"p_kind": string,"p_organisation_id": string,"p_reference": string,"p_scan_sha256"?: string,"p_scan_size_bytes"?: number,"p_scan_type"?: string }; Returns: string
                           },
"record_wht_credit_note":
{ Args: { "p_allocation_ids"?: (string)[],"p_amount_kobo": string,"p_client_id": string,"p_id": string,"p_invoice_id"?: string,"p_issued_on": string,"p_organisation_id": string,"p_reference": string,"p_scan_sha256"?: string,"p_scan_size_bytes"?: number,"p_scan_type"?: string }; Returns: string
                           },
"record_worker_lira_choice":
{ Args: { "p_kind": string,"p_notice_version": string,"p_organisation_id": string }; Returns: string
                           },
"reenable_google_sign_in":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"refresh_invoice_draft":
{ Args: { "p_actor": string,"p_draft": Json,"p_event": string,"p_expected_sha256": string,"p_invoice_id": string,"p_organisation_id": string }; Returns: Json
                           },
"refresh_subscription_status":
{ Args: { "p_organisation_id": string,"p_today": string }; Returns: string
                           },
"refresh_timesheet_lines":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"refresh_timesheets_recent":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"refuse_training":
{ Args: { "p_assignment_id": string,"p_cancel": boolean,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"refuse_worker_document_upload":
{ Args: { "p_actor": string,"p_file_id": string,"p_organisation_id": string }; Returns: string
                           },
"reject_contract_document":
{ Args: { "p_actor": string,"p_document_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"reject_timesheet_line":
{ Args: { "p_line_id": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"reject_worker_certificate":
{ Args: { "p_certificate_id": string,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"release_company_closure_notice":
{ Args: { "p_closure_id": string,"p_kind": string }; Returns: undefined
                           },
"release_offer_email":
{ Args: { "p_kind": string,"p_ref": string }; Returns: undefined
                           },
"release_payroll_run":
{ Args: { "p_batch_id": string,"p_file_sha256": string,"p_organisation_id": string,"p_run_id": string,"p_uploaded_on"?: string }; Returns: string
                           },
"release_payroll_run_own_pay":
{ Args: { "p_batch_id": string,"p_file_sha256": string,"p_organisation_id": string,"p_run_id": string,"p_uploaded_on"?: string }; Returns: string
                           },
"release_subscription_notice":
{ Args: { "p_invoice_id": string,"p_kind": string,"p_organisation_id": string }; Returns: undefined
                           },
"remind_certificate_renewals":
{ Args: { "p_certificate_ids": (string)[],"p_organisation_id": string }; Returns: Json
                           },
"remind_letters":
{ Args: { "p_letter_ids": (string)[],"p_organisation_id": string }; Returns: Json
                           },
"reminder_candidates":
{ Args: { "p_organisation_id": string }; Returns: {
              "client_id": string,"client_paused": boolean,"currency": string,"due_date": string,"invoice_id": string,"invoice_paused": boolean,"issue_date": string,"number": string,"number_value": number,"organisation_id": string,"outstanding_kobo": string,"reminder_cap": number,"reminder_days_after_due": (number)[],"reminder_days_before_due": number,"reminder_repeat_days": number,"reminders_enabled": boolean,"steps_answered": (string)[],"terms_days": number,"timezone": string,"total_kobo": string
            }[]
                           },
"reminder_digest_counts":
{ Args: { "p_decides_all": boolean,"p_hours_from"?: string,"p_hours_to"?: string,"p_keys": (string)[],"p_organisation_id": string,"p_pay_end"?: string,"p_pay_start"?: string,"p_user_id": string }; Returns: Json
                           },
"reminder_rota_places":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"reminders_paused":
{ Args: { "p_organisation_id": string }; Returns: boolean
                           },
"remove_assignment":
{ Args: { "p_assignment_id": string,"p_organisation_id": string,"p_reason"?: string }; Returns: Json
                           },
"remove_contract_document":
{ Args: { "p_document_id": string,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"remove_hmo_enrolment":
{ Args: { "p_enrolment_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"remove_member":
{ Args: { "p_membership_id": string,"p_organisation_id": string }; Returns: {
              "member_email": string,"member_name": string,"member_user_id": string,"old_role": Database["public"]['Enums']["membership_role"]
            }[]
                           },
"remove_my_id_card_picture":
{ Args: { "p_organisation_id": string }; Returns: undefined
                           },
"remove_my_profile_photo":
{ Args: { "p_organisation_id": string }; Returns: {
              "photo_id": string,"storage_path": string
            }[]
                           },
"remove_payroll_adjustment":
{ Args: { "p_adjustment_id": string,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"remove_profile_photo":
{ Args: { "p_membership_id"?: string,"p_organisation_id": string,"p_reason": string,"p_worker_id"?: string }; Returns: {
              "photo_id": string,"storage_path": string
            }[]
                           },
"remove_project_budget_line":
{ Args: { "p_base_version": number,"p_line_id": string,"p_organisation_id": string,"p_project_id": string,"p_reason": string }; Returns: Json
                           },
"remove_project_milestone":
{ Args: { "p_base_version": number,"p_organisation_id": string,"p_phase_id": string,"p_project_id": string,"p_reason": string }; Returns: Json
                           },
"remove_project_phase":
{ Args: { "p_organisation_id": string,"p_phase_id": string }; Returns: Json
                           },
"remove_public_holiday":
{ Args: { "p_holiday_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"remove_worker_certificate":
{ Args: { "p_certificate_id": string,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"reopen_company":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"reopen_timesheet_line":
{ Args: { "p_line_id": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"replace_hand_payments":
{ Args: { "p_allocations": Json,"p_client_id": string,"p_credit_kept_kobo": string,"p_line_id": string,"p_organisation_id": string,"p_payment_ids": (string)[],"p_reason": string }; Returns: string
                           },
"reply_to_staff_query":
{ Args: { "p_body": string,"p_organisation_id": string,"p_query_id": string }; Returns: Json
                           },
"report_download_allowed":
{ Args: { "p_organisation_id": string }; Returns: boolean
                           },
"report_incident":
{ Args: { "p_about_supervisor"?: boolean,"p_client_event_id": string,"p_description": string,"p_expected_organisation_id": string,"p_expected_worker_id": string,"p_kind_id": string,"p_occurred_at": string,"p_severity": string,"p_site_id": string,"p_title": string }; Returns: Json
                           },
"request_contractor_bank_change":
{ Args: { "p_account_name": string,"p_bank_code": string,"p_bank_name": string,"p_contractor_id": string,"p_new_id": string,"p_number_enc": string,"p_number_last4": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"request_gate":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"request_leave":
{ Args: { "p_end_date": string,"p_half"?: string,"p_leave_type_id": string,"p_organisation_id": string,"p_reason"?: string,"p_start_date": string }; Returns: Json
                           },
"request_my_data_copy":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"request_org_bank_account":
{ Args: { "p_account_name": string,"p_bank_account_digest"?: string,"p_bank_account_enc": string,"p_bank_account_last4": string,"p_bank_code"?: string,"p_bank_lookup_id"?: string,"p_bank_name": string,"p_id": string,"p_name_check"?: Database["public"]['Enums']["bank_name_check"],"p_name_check_reason"?: string,"p_organisation_id": string,"p_reason"?: string }; Returns: {
              "account_name": string,"id": string,"single_approver": boolean,"status": Database["public"]['Enums']["org_bank_account_status"]
            }[]
                           },
"request_owner_change":
{ Args: { "p_email"?: string,"p_kind": Database["public"]['Enums']["owner_change_kind"],"p_membership_id"?: string,"p_new_role"?: Database["public"]['Enums']["membership_role"],"p_organisation_id": string,"p_reason"?: string }; Returns: {
              "change_id": string,"change_status": Database["public"]['Enums']["owner_change_status"],"invite_token": string
            }[]
                           },
"request_project_phase_review":
{ Args: { "p_note": string,"p_organisation_id": string,"p_phase_id": string,"p_project_id": string }; Returns: Json
                           },
"request_worker_documents":
{ Args: { "p_organisation_id": string,"p_type_ids": (string)[],"p_worker_ids": (string)[] }; Returns: Json
                           },
"required_shifts":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "band": string,"contract_id": string,"ends_at": string,"kind": string,"post_id": string,"post_name": string,"required_count": number,"requirement_id": string,"role": string,"shift_date": string,"site_id": string,"starts_at": string,"unit": string
            }[]
                           },
"resend_membership_invite":
{ Args: { "p_invite_id": string,"p_organisation_id": string }; Returns: {
              "invite_email": string,"invite_expires_at": string,"invite_role": Database["public"]['Enums']["membership_role"],"token": string
            }[]
                           },
"resend_self_onboarding_invite":
{ Args: { "p_invite_id": string,"p_organisation_id": string }; Returns: {
              "invite_email": string,"invite_expires_at": string,"invite_job_title": string,"invite_role": string,"token": string
            }[]
                           },
"reset_two_step":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_user_id": string }; Returns: undefined
                           },
"resolve_suspected_duplicate":
{ Args: { "p_decision": string,"p_line_id": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"retire_project_kpi":
{ Args: { "p_kpi_id": string,"p_organisation_id": string }; Returns: Json
                           },
"return_payroll_run":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_run_id": string }; Returns: string
                           },
"revenue_lines":
{ Args: { "p_after"?: string,"p_from": string,"p_limit"?: number,"p_organisation_id": string,"p_to": string }; Returns: {
              "amount_kobo": number,"client_id": string,"contract_id": string,"credit_note_id": string,"credit_note_number": string,"currency": string,"description": string,"invoice_id": string,"invoice_number": string,"line_key": string,"line_kind": string,"month": string,"site_id": string,"source": string
            }[]
                           },
"reverse_allocation":
{ Args: { "p_allocation_id": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"reverse_cost_entry":
{ Args: { "p_entry_id": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"reverse_hand_payment":
{ Args: { "p_organisation_id": string,"p_payment_id": string,"p_reason": string }; Returns: undefined
                           },
"reverse_payout_match":
{ Args: { "p_group_id": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"reverse_payroll_run":
{ Args: { "p_not_uploaded"?: boolean,"p_organisation_id": string,"p_reason": string,"p_run_id": string }; Returns: string
                           },
"review_note":
{ Args: { "p_note"?: string,"p_organisation_id": string,"p_reason": string,"p_review_id": string,"p_step": string }; Returns: undefined
                           },
"revoke_membership_invite":
{ Args: { "p_invite_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"role_grant_notices_due":
{ Args: { "p_organisation_id": string }; Returns: {
              "actor_id": string,"id": string,"member_user_id": string,"needs_payroll_confirmation": boolean,"organisation_id": string,"pack": Database["public"]['Enums']["membership_role"],"sent_to": (string)[]
            }[]
                           },
"roster_assignment_details":
{ Args: { "p_from": string,"p_organisation_id": string,"p_site_id": string,"p_to": string }; Returns: {
              "assigned_at": string,"assigned_by": string,"id": string,"removed_at": string,"removed_by": string,"removed_reason": string
            }[]
                           },
"roster_leave":
{ Args: { "p_from": string,"p_organisation_id": string,"p_site_id"?: string,"p_to": string }; Returns: {
              "end_date": string,"half": string,"start_date": string,"status": string,"worker_id": string
            }[]
                           },
"roster_leave_removals":
{ Args: { "p_from": string,"p_organisation_id": string,"p_site_id": string,"p_to": string }; Returns: {
              "assignment_id": string,"post_id": string,"shift_date": string,"worker_id": string
            }[]
                           },
"roster_manageable_sites":
{ Args: { "p_organisation_id": string }; Returns: {
              "archived": boolean,"client_name": string,"kind": string,"scope": string,"site_id": string,"site_name": string
            }[]
                           },
"roster_notice_targets":
{ Args: { "p_organisation_id": string,"p_site_id": string,"p_week_start": string }; Returns: Json
                           },
"roster_publication_status":
{ Args: { "p_organisation_id": string,"p_site_id": string,"p_week_start": string }; Returns: Json
                           },
"rotate_checkpoint_qr":
{ Args: { "p_checkpoint_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"rotation_plan_context":
{ Args: { "p_from": string,"p_organisation_id": string,"p_site_id"?: string,"p_to": string }; Returns: Json
                           },
"save_checklist_template":
{ Args: { "p_applies_to": string,"p_categories"?: (Database["public"]['Enums']["worker_category"])[],"p_department_ids"?: (string)[],"p_kind": string,"p_name": string,"p_organisation_id": string,"p_tasks": Json,"p_template_id"?: string,"p_version"?: number }; Returns: string
                           },
"save_contractor":
{ Args: { "p_archived": boolean,"p_contractor_id": string,"p_kind": string,"p_name": string,"p_organisation_id": string,"p_residence_state": string,"p_resident": boolean,"p_tin": string }; Returns: string
                           },
"save_cost_category":
{ Args: { "p_archived"?: boolean,"p_category_id"?: string,"p_kind"?: string,"p_name"?: string,"p_organisation_id": string }; Returns: Json
                           },
"save_document_type":
{ Args: { "p_files_seen"?: number,"p_hr_only": boolean,"p_manager_reads": boolean,"p_name": string,"p_needs_expiry": boolean,"p_organisation_id": string,"p_required_categories"?: (Database["public"]['Enums']["worker_category"])[],"p_required_department_ids"?: (string)[],"p_required_of": string,"p_restricted": boolean,"p_type_id"?: string,"p_warn_days"?: number }; Returns: string
                           },
"save_draft_rate_card":
{ Args: { "p_contract_id": string,"p_effective_from": string,"p_lines": Json,"p_note"?: string,"p_organisation_id": string }; Returns: string
                           },
"save_equipment_item":
{ Args: { "p_condition"?: string,"p_item_id"?: string,"p_kind_id": string,"p_name"?: string,"p_organisation_id": string,"p_tag"?: string }; Returns: string
                           },
"save_equipment_kind":
{ Args: { "p_counted"?: boolean,"p_kind_id"?: string,"p_name": string,"p_organisation_id": string }; Returns: string
                           },
"save_hmo_enrolment":
{ Args: { "p_ends_on": string,"p_enrolment_id": string,"p_keep_number": boolean,"p_new_id": string,"p_number_enc": string,"p_number_last4": string,"p_organisation_id": string,"p_plan_id": string,"p_starts_on": string,"p_worker_id": string }; Returns: string
                           },
"save_hmo_plan":
{ Args: { "p_organisation_id": string,"p_plan_id": string,"p_plan_name": string,"p_provider_name": string,"p_retired": boolean }; Returns: string
                           },
"save_import_check":
{ Args: { "p_batch_id": string,"p_check": Json,"p_final": boolean,"p_organisation_id": string,"p_rows": Json }; Returns: undefined
                           },
"save_job_opening":
{ Args: { "p_department_id"?: string,"p_description"?: string,"p_opening_id"?: string,"p_organisation_id": string,"p_positions"?: number,"p_site_id"?: string,"p_title": string }; Returns: string
                           },
"save_leave_type":
{ Args: { "p_carry_over_cap_days"?: number,"p_counting": string,"p_days_per_year"?: number,"p_leave_type_id"?: string,"p_min_service_months": number,"p_name": string,"p_needs_certificate": boolean,"p_organisation_id": string,"p_paid": boolean,"p_pay_percent"?: number,"p_status": string }; Returns: string
                           },
"save_letter_template":
{ Args: { "p_body": string,"p_is_contract": boolean,"p_kind": string,"p_name": string,"p_organisation_id": string,"p_private": boolean,"p_template_id"?: string }; Returns: Json
                           },
"save_manager_review":
{ Args: { "p_answers": Json,"p_organisation_id": string,"p_review_id": string,"p_seen"?: string,"p_share"?: boolean,"p_summary"?: string }; Returns: undefined
                           },
"save_payroll_results":
{ Args: { "p_actor": string,"p_inputs_sha256": string,"p_organisation_id": string,"p_results": Json,"p_run_id": string }; Returns: Json
                           },
"save_pension_file_layout":
{ Args: { "p_columns": (string)[],"p_organisation_id": string,"p_pfa_name": string,"p_totals_row": boolean }; Returns: Json
                           },
"save_person_field":
{ Args: { "p_archived"?: boolean,"p_choices": (string)[],"p_field_id": string,"p_is_filter": boolean,"p_kind": string,"p_name": string,"p_organisation_id": string,"p_visibility": string }; Returns: string
                           },
"save_person_field_values":
{ Args: { "p_dry_run"?: boolean,"p_organisation_id": string,"p_rows": Json }; Returns: Json
                           },
"save_project":
{ Args: { "p_client_id"?: string,"p_contract_id"?: string,"p_description"?: string,"p_kind"?: string,"p_manager_membership_id"?: string,"p_name"?: string,"p_organisation_id": string,"p_project_id"?: string,"p_project_type"?: string,"p_site_id"?: string,"p_start_date"?: string,"p_status"?: string,"p_target_date"?: string }; Returns: Json
                           },
"save_project_budget_line":
{ Args: { "p_amount_kobo": string,"p_base_version"?: number,"p_category": string,"p_cost_category_id"?: string,"p_description": string,"p_line_id"?: string,"p_organisation_id": string,"p_phase_id"?: string,"p_project_id": string,"p_reason"?: string }; Returns: Json
                           },
"save_project_checklist_item":
{ Args: { "p_item_id"?: string,"p_label"?: string,"p_organisation_id": string,"p_remove"?: boolean,"p_task_id": string }; Returns: Json
                           },
"save_project_kpi":
{ Args: { "p_amber"?: string,"p_direction"?: string,"p_expected_updated_at"?: string,"p_kpi_id"?: string,"p_name"?: string,"p_organisation_id": string,"p_project_id": string,"p_target"?: string,"p_unit"?: string }; Returns: Json
                           },
"save_project_phase":
{ Args: { "p_end_date"?: string,"p_name"?: string,"p_organisation_id": string,"p_phase_id"?: string,"p_project_id": string,"p_start_date"?: string,"p_status"?: string }; Returns: Json
                           },
"save_project_task":
{ Args: { "p_assignee_membership_id"?: string,"p_assignee_worker_id"?: string,"p_due_date"?: string,"p_expected_updated_at"?: string,"p_notes"?: string,"p_organisation_id": string,"p_phase_id"?: string,"p_priority"?: string,"p_project_id": string,"p_start_date"?: string,"p_status"?: string,"p_task_id"?: string,"p_title"?: string }; Returns: Json
                           },
"save_purchase_request":
{ Args: { "p_amount_kobo": number,"p_needed_by": string,"p_organisation_id": string,"p_quote_id"?: string,"p_reason": string,"p_request_id"?: string,"p_title": string,"p_version"?: number }; Returns: Json
                           },
"save_review_form":
{ Args: { "p_form_id"?: string,"p_name": string,"p_organisation_id": string,"p_questions": Json,"p_scale"?: (string)[],"p_scale_name"?: string }; Returns: string
                           },
"save_self_review":
{ Args: { "p_answers": Json,"p_organisation_id": string,"p_review_id": string,"p_submit"?: boolean }; Returns: undefined
                           },
"save_setup_answers":
{ Args: { "p_company_name": string,"p_has_clients"?: boolean,"p_head_office_state": string,"p_industry": string,"p_organisation_id": string,"p_runs_payroll": boolean,"p_sends_invoices": boolean,"p_staff_band": string }; Returns: Json
                           },
"save_stock_item":
{ Args: { "p_archived"?: boolean,"p_category_id"?: string,"p_clear_category"?: boolean,"p_is_equipment"?: boolean,"p_item_id"?: string,"p_name"?: string,"p_organisation_id": string,"p_reorder_level_milli"?: string,"p_unit"?: string }; Returns: Json
                           },
"save_store":
{ Args: { "p_archived"?: boolean,"p_clear_keeper"?: boolean,"p_keeper_membership_id"?: string,"p_name"?: string,"p_organisation_id": string,"p_site_id"?: string,"p_store_id"?: string }; Returns: Json
                           },
"save_survey":
{ Args: { "p_audience"?: string,"p_group_id"?: string,"p_intro"?: string,"p_organisation_id": string,"p_questions": Json,"p_survey_id"?: string,"p_title": string }; Returns: string
                           },
"save_training_course":
{ Args: { "p_certificate_type_id"?: string,"p_course_id"?: string,"p_description"?: string,"p_link"?: string,"p_name": string,"p_organisation_id": string,"p_valid_months"?: number }; Returns: string
                           },
"save_worker_mapping":
{ Args: { "p_department_id"?: string,"p_line_manager_membership_id"?: string,"p_line_manager_worker_id"?: string,"p_organisation_id": string,"p_project_ids"?: (string)[],"p_site_id"?: string,"p_worker_id": string }; Returns: Json
                           },
"seal_supplier_bill_file":
{ Args: { "p_actor": string,"p_file_id": string,"p_file_name": string,"p_sha256": string,"p_size_bytes": number }; Returns: undefined
                           },
"seed_cost_categories":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"seed_stock_items":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"self_onboarding_emails_sent":
{ Args: { "p_organisation_id": string }; Returns: {
              "company": number,"overall": number
            }[]
                           },
"self_onboarding_lookup":
{ Args: { "p_mark_opened"?: boolean,"p_token": string }; Returns: {
              "email": string,"expires_at": string,"invite_id": string,"job_title": string,"on_payroll": boolean,"organisation_id": string,"organisation_name": string,"role": string,"state": string,"user_id": string
            }[]
                           },
"send_document_expiry_reminders":
{ Args: { "p_limit"?: number }; Returns: Json
                           },
"send_letter":
{ Args: { "p_audience": string,"p_categories"?: (Database["public"]['Enums']["worker_category"])[],"p_department_ids"?: (string)[],"p_due_days"?: number,"p_leave_out_missing"?: boolean,"p_new_joiners"?: boolean,"p_office_ids"?: (string)[],"p_organisation_id": string,"p_replaces"?: string,"p_template_id": string,"p_version_id": string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"send_offer":
{ Args: { "p_organisation_id": string,"p_person": Json,"p_template_id": string,"p_version_id": string }; Returns: Json
                           },
"set_alert_work_hours":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: undefined
                           },
"set_annual_working_days":
{ Args: { "p_days": number,"p_effective_from": string,"p_organisation_id": string }; Returns: string
                           },
"set_app_mode":
{ Args: { "p_mode": string,"p_organisation_id": string }; Returns: Json
                           },
"set_approval_extra_step":
{ Args: { "p_enabled": boolean,"p_kind": string,"p_membership_id"?: string,"p_organisation_id": string,"p_over_days"?: number,"p_over_kobo"?: number,"p_role"?: string }; Returns: Json
                           },
"set_attendance":
{ Args: { "p_attendance": string,"p_dry_run"?: boolean,"p_effective_from": string,"p_no_approver_known"?: boolean,"p_organisation_id": string,"p_scope": string,"p_target": string }; Returns: Json
                           },
"set_billing_reminders":
{ Args: { "p_enabled": boolean,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"set_bills_need_request":
{ Args: { "p_on": boolean,"p_organisation_id": string }; Returns: undefined
                           },
"set_branch_limit":
{ Args: { "p_limited": boolean,"p_membership_id": string,"p_organisation_id": string,"p_site_ids": (string)[] }; Returns: undefined
                           },
"set_buying":
{ Args: { "p_enabled": boolean,"p_organisation_id": string }; Returns: undefined
                           },
"set_client_tax_settings":
{ Args: { "p_client_id": string,"p_deducts_wht": string,"p_organisation_id": string,"p_reason"?: string,"p_withholds_vat": boolean }; Returns: undefined
                           },
"set_company_brief":
{ Args: { "p_mode": string,"p_organisation_id": string,"p_time": string }; Returns: Json
                           },
"set_company_business_type":
{ Args: { "p_business_type": string,"p_organisation_id": string }; Returns: Json
                           },
"set_company_chat":
{ Args: { "p_mode": string,"p_organisation_id": string }; Returns: Json
                           },
"set_company_chat_groups":
{ Args: { "p_groups": Json,"p_organisation_id": string }; Returns: Json
                           },
"set_company_document_style":
{ Args: { "p_accent": string,"p_main": string,"p_organisation_id": string,"p_soft": string,"p_style": string }; Returns: Json
                           },
"set_company_lira":
{ Args: { "p_enabled": boolean,"p_organisation_id": string }; Returns: Json
                           },
"set_company_modules":
{ Args: { "p_organisation_id": string,"p_payroll_enabled": boolean,"p_people_enabled": boolean,"p_shifts_enabled": boolean }; Returns: Json
                           },
"set_company_sections":
{ Args: { "p_billing_enabled": boolean,"p_organisation_id": string,"p_projects_enabled": boolean,"p_waiting_seen"?: string }; Returns: Json
                           },
"set_company_words":
{ Args: { "p_organisation_id": string,"p_people_word"?: string,"p_place_word"?: string }; Returns: Json
                           },
"set_contract_rebill_terms":
{ Args: { "p_contract_id": string,"p_effective_from": string,"p_markup_bps": number,"p_organisation_id": string,"p_reason": string,"p_rebill_materials": boolean }; Returns: Json
                           },
"set_contract_vat_off_reason":
{ Args: { "p_basis": string,"p_contract_id": string,"p_note": string,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"set_contract_vat_treatment":
{ Args: { "p_contract_id": string,"p_organisation_id": string,"p_reason": string,"p_reference": string,"p_treatment": string }; Returns: undefined
                           },
"set_contractors_enabled":
{ Args: { "p_enabled": boolean,"p_organisation_id": string }; Returns: Json
                           },
"set_cost_grant":
{ Args: { "p_grant_id": string,"p_name": string,"p_organisation_id": string }; Returns: string
                           },
"set_daily_email":
{ Args: { "p_on": boolean,"p_organisation_id": string }; Returns: Json
                           },
"set_equipment_value":
{ Args: { "p_item_id": string,"p_organisation_id": string,"p_value_kobo"?: number }; Returns: undefined
                           },
"set_expense_claim_costing":
{ Args: { "p_claim_id": string,"p_organisation_id": string,"p_project_id"?: string,"p_rebillable"?: boolean,"p_tag_id"?: string,"p_tag_kind": string }; Returns: Json
                           },
"set_expense_settings":
{ Args: { "p_enabled": boolean,"p_finance_limit_kobo": number,"p_organisation_id": string }; Returns: Json
                           },
"set_goal":
{ Args: { "p_description"?: string,"p_due_on": string,"p_organisation_id": string,"p_title": string,"p_worker_ids": (string)[] }; Returns: Json
                           },
"set_headcount_plan":
{ Args: { "p_department_id"?: string,"p_from_month": string,"p_job_title"?: string,"p_organisation_id": string,"p_planned"?: number,"p_site_id"?: string }; Returns: string
                           },
"set_health_plans_enabled":
{ Args: { "p_enabled": boolean,"p_organisation_id": string }; Returns: Json
                           },
"set_holiday_pay_multiplier":
{ Args: { "p_effective_from": string,"p_multiplier_bps": number,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"set_id_cards_enabled":
{ Args: { "p_enabled": boolean,"p_organisation_id": string }; Returns: undefined
                           },
"set_itf_turnover_flag":
{ Args: { "p_effective_from": string,"p_organisation_id": string,"p_reason": string,"p_value": boolean }; Returns: string
                           },
"set_job_applicant_cv":
{ Args: { "p_actor": string,"p_applicant_id": string,"p_file_id": string,"p_file_name": string,"p_organisation_id": string,"p_sha256": string,"p_size_bytes": number }; Returns: undefined
                           },
"set_job_applicant_hold":
{ Args: { "p_applicant_id": string,"p_organisation_id": string,"p_reason"?: string }; Returns: undefined
                           },
"set_job_applicant_stage":
{ Args: { "p_applicant_id": string,"p_organisation_id": string,"p_stage": string }; Returns: undefined
                           },
"set_job_opening_status":
{ Args: { "p_open": boolean,"p_opening_id": string,"p_organisation_id": string }; Returns: number
                           },
"set_leave_rules":
{ Args: { "p_accrual": string,"p_borrow_days"?: number,"p_half_days": boolean,"p_organisation_id": string }; Returns: Json
                           },
"set_line_break":
{ Args: { "p_line_id": string,"p_minutes": number,"p_organisation_id": string,"p_reason": string,"p_took": boolean }; Returns: Json
                           },
"set_my_morning_brief":
{ Args: { "p_on": boolean,"p_organisation_id": string }; Returns: boolean
                           },
"set_offboarding_policy":
{ Args: { "p_effective_from": string,"p_organisation_id": string,"p_probation_notice_days": number }; Returns: string
                           },
"set_office_pay_rule":
{ Args: { "p_dry_run"?: boolean,"p_effective_from": string,"p_follows": string,"p_no_approver_known"?: boolean,"p_organisation_id": string,"p_site_id": string }; Returns: Json
                           },
"set_opening_public":
{ Args: { "p_on": boolean,"p_opening_id": string,"p_organisation_id": string,"p_privacy_email"?: string,"p_privacy_url"?: string }; Returns: string
                           },
"set_overhead_rule":
{ Args: { "p_basis": string,"p_category_id"?: string,"p_effective_from": string,"p_organisation_id": string }; Returns: Json
                           },
"set_patrol_schedule":
{ Args: { "p_checkpoint_ids": (string)[],"p_days_of_week": (number)[],"p_effective_from": string,"p_end_time": string,"p_every_minutes": number,"p_grace_minutes": number,"p_organisation_id": string,"p_site_id": string,"p_start_time": string }; Returns: string
                           },
"set_pay_grades":
{ Args: { "p_enabled": boolean,"p_organisation_id": string }; Returns: undefined
                           },
"set_pay_item_retired":
{ Args: { "p_item_id": string,"p_organisation_id": string,"p_retired": boolean }; Returns: undefined
                           },
"set_payroll_nhf_number":
{ Args: { "p_id": string,"p_last4": string,"p_nhf_number_enc": string,"p_organisation_id": string,"p_reason": string,"p_worker_id": string }; Returns: string
                           },
"set_person_field_order":
{ Args: { "p_field_ids": (string)[],"p_organisation_id": string }; Returns: undefined
                           },
"set_probation_policy":
{ Args: { "p_effective_from": string,"p_organisation_id": string,"p_preset": string }; Returns: string
                           },
"set_project_member":
{ Args: { "p_membership_id": string,"p_organisation_id": string,"p_project_id": string,"p_remove"?: boolean }; Returns: Json
                           },
"set_project_milestone":
{ Args: { "p_amount_kobo": string,"p_base_version"?: number,"p_organisation_id": string,"p_phase_id": string,"p_project_id": string,"p_reason"?: string,"p_service_type": string,"p_wht_rate_bps"?: number }; Returns: Json
                           },
"set_project_scope":
{ Args: { "p_acceptance_criteria"?: string,"p_deliverables": string,"p_in_scope"?: string,"p_organisation_id": string,"p_out_of_scope"?: string,"p_project_id": string }; Returns: Json
                           },
"set_project_task_dependency":
{ Args: { "p_depends_on_task_id": string,"p_organisation_id": string,"p_remove"?: boolean,"p_task_id": string }; Returns: Json
                           },
"set_project_task_status":
{ Args: { "p_organisation_id": string,"p_status": string,"p_task_id": string }; Returns: Json
                           },
"set_project_tools":
{ Args: { "p_mode": string,"p_organisation_id": string }; Returns: Json
                           },
"set_project_work":
{ Args: { "p_from": string,"p_organisation_id": string,"p_project_id": string,"p_to": string,"p_untag"?: boolean }; Returns: Json
                           },
"set_purchase_first_approver":
{ Args: { "p_organisation_id": string,"p_user_id": string }; Returns: undefined
                           },
"set_reminder":
{ Args: { "p_kind": string,"p_on": boolean,"p_organisation_id": string }; Returns: boolean
                           },
"set_reminder_pause":
{ Args: { "p_client_id": string,"p_invoice_id": string,"p_organisation_id": string,"p_pause": boolean,"p_reason": string }; Returns: Json
                           },
"set_remittance_due_days":
{ Args: { "p_itf"?: number,"p_nhf"?: number,"p_nsitf"?: number,"p_organisation_id": string,"p_paye"?: number }; Returns: undefined
                           },
"set_rota_pay_exception":
{ Args: { "p_dry_run"?: boolean,"p_no_approver_known"?: boolean,"p_organisation_id": string,"p_period_start": string,"p_reason": string,"p_usual_days": boolean,"p_worker_id": string }; Returns: Json
                           },
"set_rotation_clause":
{ Args: { "p_confirmed": boolean,"p_effective_from": string,"p_organisation_id": string }; Returns: string
                           },
"set_shift_swap_settings":
{ Args: { "p_enabled": boolean,"p_notice_hours": number,"p_organisation_id": string }; Returns: undefined
                           },
"set_staff_part":
{ Args: { "p_enabled": boolean,"p_organisation_id": string,"p_part": string }; Returns: Json
                           },
"set_stand_in":
{ Args: { "p_end": string,"p_membership_id": string,"p_organisation_id": string,"p_start": string }; Returns: string
                           },
"set_supplier_bill_vat":
{ Args: { "p_bill_id": string,"p_claimable": boolean,"p_organisation_id": string }; Returns: undefined
                           },
"set_tablet_clock_in":
{ Args: { "p_enabled": boolean,"p_organisation_id": string }; Returns: Json
                           },
"set_training_course_status":
{ Args: { "p_active": boolean,"p_course_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"set_two_step_rule":
{ Args: { "p_organisation_id": string,"p_who": string }; Returns: boolean
                           },
"set_weekly_pay":
{ Args: { "p_enabled": boolean,"p_organisation_id": string }; Returns: undefined
                           },
"set_work_rules":
{ Args: { "p_block_over_cap"?: boolean,"p_break_after_minutes"?: number,"p_break_billing"?: string,"p_break_minutes"?: number,"p_break_mode"?: string,"p_break_paid"?: boolean,"p_cap_day_minutes"?: number,"p_cap_night_minutes"?: number,"p_effective_from": string,"p_organisation_id": string,"p_ot_after_minutes"?: number,"p_ot_holiday_bps"?: number,"p_ot_rest_day_bps"?: number,"p_ot_weekday_bps"?: number,"p_warn_rest_day"?: boolean }; Returns: string
                           },
"set_work_week":
{ Args: { "p_days": (number)[],"p_organisation_id": string }; Returns: (number)[]
                           },
"set_worker_cost_split":
{ Args: { "p_effective_from": string,"p_organisation_id": string,"p_parts": Json,"p_reason": string,"p_worker_id": string }; Returns: string
                           },
"set_worker_lira":
{ Args: { "p_daily_cap": number,"p_enabled": boolean,"p_organisation_id": string,"p_privacy_version": string }; Returns: Json
                           },
"set_worker_pay_exclusion":
{ Args: { "p_dry_run"?: boolean,"p_effective_from": string,"p_excluded": boolean,"p_no_approver_known"?: boolean,"p_organisation_id": string,"p_reason": string,"p_worker_id": string }; Returns: Json
                           },
"set_worker_rotation":
{ Args: { "p_anchor_date": string,"p_effective_from": string,"p_night_post_id": string,"p_no_approver_known"?: boolean,"p_organisation_id": string,"p_pattern_id": string,"p_post_id": string,"p_worker_id": string }; Returns: string
                           },
"set_worker_weekly_pay":
{ Args: { "p_effective_from": string,"p_organisation_id": string,"p_weekly": boolean,"p_worker_id": string }; Returns: undefined
                           },
"settle_worker_pay":
{ Args: { "p_days"?: (string)[],"p_dry_run"?: boolean,"p_no_approver_known"?: boolean,"p_organisation_id": string,"p_reason": string,"p_run_id"?: string,"p_undoes"?: string,"p_worker_id": string }; Returns: Json
                           },
"shift_claims_waiting":
{ Args: { "p_organisation_id": string }; Returns: number
                           },
"shift_swap_board":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"shift_swap_choices":
{ Args: { "p_offer_id": string,"p_organisation_id": string }; Returns: Json
                           },
"shift_swap_notice":
{ Args: { "p_claim_id": string,"p_event": string,"p_offer_id": string,"p_organisation_id": string }; Returns: Json
                           },
"shift_swaps_on":
{ Args: { "p_organisation_id": string }; Returns: boolean
                           },
"sign_letter":
{ Args: { "p_agreed": boolean,"p_letter_id": string,"p_organisation_id": string,"p_pdf_sha256": string,"p_typed_name": string }; Returns: string
                           },
"sign_review":
{ Args: { "p_comment"?: string,"p_organisation_id": string,"p_review_id": string }; Returns: undefined
                           },
"site_checkpoint_tokens":
{ Args: { "p_organisation_id": string,"p_site_id": string }; Returns: {
              "checkpoint_id": string,"name": string,"qr_token": string,"sort_order": number
            }[]
                           },
"site_geofences":
{ Args: { "p_organisation_id": string,"p_site_id"?: string }; Returns: {
              "area_m2": number,"boundary": Json,"centre_lat": number,"centre_lng": number,"radius_m": number,"site_id": string
            }[]
                           },
"site_labour_totals":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: Json
                           },
"small_business_declaration_on":
{ Args: { "p_on": string,"p_organisation_id": string }; Returns: {
              "declared_at": string,
"declared_by": string,
"fixed_assets_within_limit": boolean,
"id": string,
"no_professional_services": boolean,
"organisation_id": string,
"seq": number,
"turnover_within_limit": boolean
            }[]
                          SetofOptions: {
        from: "*"
        to: "small_business_declarations"
        isOneToOne: false
        isSetofReturn: true
      } },
"small_business_turnover":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "day": string,"net_kobo": string
            }[]
                           },
"sole_owner_clock_link_option":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"solo_bank_cancel_token_lookup":
{ Args: { "p_token_id": string }; Returns: {
              "account_id": string,"applies_after": string,"bank_account_last4": string,"bank_name": string,"expires_at": string,"new_approver_hold": boolean,"organisation_name": string,"solo_change": boolean,"status": Database["public"]['Enums']["org_bank_account_status"],"token_hash": string,"used_at": string
            }[]
                           },
"solo_bank_change_status":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"solo_bank_reminders_due":
{ Args: { "p_organisation_id": string }; Returns: {
              "account_id": string,"applies_after": string,"bank_account_last4": string,"bank_name": string,"new_approver_hold": boolean,"organisation_id": string,"organisation_name": string
            }[]
                           },
"solo_cancel_link_attempt_allowed":
{ Args: { "p_keys": (string)[] }; Returns: boolean
                           },
"solo_reauth_allowed":
{ Args: { "p_key": string }; Returns: boolean
                           },
"spread_wht_credit_note":
{ Args: { "p_id": string,"p_organisation_id": string }; Returns: number
                           },
"staff_document_counts":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"staff_documents":
{ Args: { "p_category"?: Database["public"]['Enums']["worker_category"],"p_department_id"?: string,"p_limit"?: number,"p_lira"?: boolean,"p_list": string,"p_offset"?: number,"p_organisation_id": string,"p_type_id"?: string }; Returns: Json
                           },
"stand_in_decide":
{ Args: { "p_approve": boolean,"p_business"?: boolean,"p_id": string,"p_kind": string,"p_organisation_id": string,"p_reason"?: string,"p_stand_in_id": string }; Returns: Json
                           },
"stand_in_overview":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"stand_in_receipt_path":
{ Args: { "p_claim_id": string,"p_organisation_id": string,"p_stand_in_id": string }; Returns: string
                           },
"stand_in_waiting":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"start_bank_verification_upload":
{ Args: { "p_file_ext": string,"p_organisation_id": string }; Returns: Json
                           },
"start_checklist":
{ Args: { "p_counts_from"?: string,"p_organisation_id": string,"p_template_id": string,"p_worker_id": string }; Returns: string
                           },
"start_contract_without_rates":
{ Args: { "p_contract_id": string,"p_go_live_date"?: string,"p_organisation_id": string,"p_send_welcome"?: boolean }; Returns: Json
                           },
"start_cost_evidence_upload":
{ Args: { "p_file_ext": string,"p_organisation_id": string }; Returns: Json
                           },
"start_manager_clock_link":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: Json
                           },
"start_purchase_quote":
{ Args: { "p_file_ext": string,"p_organisation_id": string }; Returns: Json
                           },
"start_review_round":
{ Args: { "p_audience": string,"p_due_on": string,"p_form_id": string,"p_group_id"?: string,"p_name": string,"p_organisation_id": string,"p_self_due_on": string,"p_worker_ids"?: (string)[] }; Returns: Json
                           },
"start_rota_without_rates":
{ Args: { "p_organisation_id": string,"p_rota": Json }; Returns: Json
                           },
"start_subscription_now":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"start_subscription_period":
{ Args: { "p_anchor": string,"p_annual_end": string,"p_annual_start": string,"p_committed_workers": number,"p_cycle": string,"p_end": string,"p_expected_start": string,"p_organisation_id": string,"p_plan_code": string,"p_start": string }; Returns: boolean
                           },
"start_supplier_bill_file":
{ Args: { "p_file_ext": string,"p_organisation_id": string }; Returns: Json
                           },
"start_worker_document_upload":
{ Args: { "p_file_ext": string,"p_organisation_id": string,"p_own"?: boolean,"p_type_id": string,"p_worker_id": string }; Returns: Json
                           },
"statutory_schedule_check":
{ Args: { "p_organisation_id": string,"p_remittance_id": string }; Returns: boolean
                           },
"stock_on_hand":
{ Args: { "p_organisation_id": string }; Returns: {
              "item_id": string,"last_moved_on": string,"qty_milli": number,"store_id": string,"value_kobo": number
            }[]
                           },
"stock_return_options":
{ Args: { "p_organisation_id": string }; Returns: {
              "project_id": string,"project_name": string,"site_id": string,"site_name": string
            }[]
                           },
"stop_checklist":
{ Args: { "p_checklist_id": string,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"stop_equipment_item":
{ Args: { "p_item_id": string,"p_organisation_id": string,"p_stop": boolean }; Returns: undefined
                           },
"stop_id_card":
{ Args: { "p_card_id": string,"p_kind": string,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"stop_patrol_schedule":
{ Args: { "p_last_day": string,"p_organisation_id": string,"p_site_id": string }; Returns: number
                           },
"stop_policy_send":
{ Args: { "p_organisation_id": string,"p_policy_send_id": string,"p_reason"?: string,"p_withdraw"?: boolean }; Returns: number
                           },
"stop_project_milestone_billing":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_review_id": string }; Returns: Json
                           },
"stop_worker_rotation":
{ Args: { "p_last_day": string,"p_no_approver_known"?: boolean,"p_organisation_id": string,"p_worker_id": string }; Returns: number
                           },
"submit_expense_claim":
{ Args: { "p_actor": string,"p_amount_kobo": string,"p_category": string,"p_mime_type": string,"p_note": string,"p_organisation_id": string,"p_receipt_id": string,"p_replaces_id"?: string,"p_sha256": string,"p_site_id"?: string,"p_size_bytes": number,"p_spent_on": string }; Returns: Json
                           },
"submit_payroll_run":
{ Args: { "p_organisation_id": string,"p_run_id": string }; Returns: string
                           },
"submit_self_onboarding":
{ Args: { "p_details": Json,"p_token": string,"p_user_id": string }; Returns: string
                           },
"submit_survey":
{ Args: { "p_answers": Json,"p_organisation_id": string,"p_survey_id": string }; Returns: undefined
                           },
"submit_worker_details":
{ Args: { "p_check": string,"p_details": Json,"p_token": string }; Returns: string
                           },
"subscription_active_workers_so_far":
{ Args: { "p_organisation_id": string }; Returns: {
              "first_name": string,"last_name": string,"period_end": string,"period_start": string,"staff_id": string,"worker_id": string
            }[]
                           },
"subscription_checkouts_to_reconcile":
{ Args: Record<PropertyKey, never>; Returns: {
              "invoice_id": string,"organisation_id": string,"payment_reference": string
            }[]
                           },
"subscription_count_active_workers":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "counted_at": string,
"id": string,
"organisation_id": string,
"period_end": string,
"period_start": string,
"worker_count": number,
"worker_ids": (string)[]
            }
                          SetofOptions: {
        from: "*"
        to: "subscription_worker_counts"
        isOneToOne: true
        isSetofReturn: false
      } },
"subscription_lira_usage":
{ Args: { "p_organisation_id": string }; Returns: {
              "allowance": number,"pack_questions": number,"used": number
            }[]
                           },
"supplier_batch_download":
{ Args: { "p_batch_id": string,"p_organisation_id": string,"p_reason"?: string }; Returns: string
                           },
"supplier_bill_checks":
{ Args: { "p_organisation_id": string }; Returns: {
              "bill_id": string,"problem": string
            }[]
                           },
"supplier_file_plan":
{ Args: { "p_bill_ids": (string)[],"p_organisation_id": string,"p_with_ciphertext": boolean }; Returns: {
              "account_last4": string,"account_name": string,"account_number_enc": string,"bank_change_id": string,"bank_code": string,"bank_name": string,"bill_id": string,"invoice_number": string,"own": boolean,"problem": string,"remaining_kobo": string,"supplier_name": string
            }[]
                           },
"supplier_list":
{ Args: { "p_organisation_id": string }; Returns: {
              "account_state": string,"archived": boolean,"has_tin": boolean,"id": string,"kind": string,"name": string,"resident": boolean
            }[]
                           },
"supplier_upload_columns":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"survey_progress":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"sweep_profile_photos":
{ Args: { "p_limit"?: number }; Returns: {
              "photo_id": string,"storage_path": string
            }[]
                           },
"switch_off_tablet":
{ Args: { "p_device_id": string,"p_organisation_id": string }; Returns: boolean
                           },
"tablet_context":
{ Args: { "p_device_id": string,"p_secret_hash": string }; Returns: {
              "company_code": string,"device_name": string,"organisation_id": string,"organisation_name": string,"site_id": string,"site_name": string,"state": string,"timezone": string
            }[]
                           },
"tablet_log_refusal":
{ Args: { "p_client_event_id": string,"p_device_id": string,"p_device_time"?: string,"p_elapsed_ms"?: number,"p_reason": string,"p_secret_hash": string,"p_sent_device_time"?: string,"p_staff_id": string }; Returns: undefined
                           },
"tablet_punch_seen":
{ Args: { "p_client_event_id": string,"p_device_id": string,"p_secret_hash": string }; Returns: {
              "auth_user_id": string,"kind": string,"punch_id": string,"recorded_at": string,"selfie_wanted": boolean,"worker_id": string
            }[]
                           },
"tablet_sign_in_begin":
{ Args: { "p_company_code": string,"p_ip_key": string,"p_staff_id": string }; Returns: {
              "alert_organisation_id": string,"auth_user_id": string,"begun_at": string,"holds_on_failure": boolean,"locks_on_failure": boolean,"organisation_id": string,"outcome": string,"pin_hash": string,"worker_id": string
            }[]
                           },
"tablet_sign_in_finish":
{ Args: { "p_begun_at"?: string,"p_ip_key": string,"p_ok": boolean,"p_worker_id": string }; Returns: {
              "alert_organisation_id": string,"outcome": string
            }[]
                           },
"take_back_agreed_rates":
{ Args: { "p_contract_id": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"tax_rule_set_on":
{ Args: { "p_on": string,"p_organisation_id": string }; Returns: {
              "adviser_confirmed_at": string,"effective_from": string,"effective_to": string,"id": string,"name": string,"policy": Json,"rules": Json
            }[]
                           },
"team_leave_open_shifts":
{ Args: { "p_organisation_id": string }; Returns: {
              "assignment_id": string,"ends_at": string,"post_id": string,"post_name": string,"request_id": string,"shift_date": string,"site_id": string,"site_name": string,"starts_at": string
            }[]
                           },
"team_members":
{ Args: { "p_organisation_id": string }; Returns: {
              "custom_role_id": string,"email": string,"full_name": string,"joined_at": string,"membership_id": string,"packs": (Database["public"]['Enums']["membership_role"])[],"role": Database["public"]['Enums']["membership_role"],"role_name": string,"user_id": string
            }[]
                           },
"team_open_shifts":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "assigned_count": number,"ends_at": string,"post_id": string,"post_name": string,"required_count": number,"shift_date": string,"site_id": string,"site_name": string,"starts_at": string
            }[]
                           },
"team_shifts":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "assignment_id": string,"can_remove": boolean,"ends_at": string,"post_id": string,"post_name": string,"shift_date": string,"site_id": string,"site_name": string,"starts_at": string,"worker_id": string
            }[]
                           },
"tell_hand_payments_apart":
{ Args: { "p_line_id": string,"p_organisation_id": string,"p_payment_ids": (string)[] }; Returns: undefined
                           },
"tick_project_checklist_item":
{ Args: { "p_done": boolean,"p_item_id": string,"p_organisation_id": string }; Returns: Json
                           },
"timesheet_cron_organisations":
{ Args: { "p_after"?: string,"p_limit"?: number }; Returns: string[]
                           },
"timesheet_review_days":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "billable": boolean,"can_decide": boolean,"can_reopen": boolean,"clean": boolean,"contract_type": string,"corrections": number,"early_minutes": number,"ends_at": string,"exceptions": (string)[],"in_accuracy_m": number,"in_device_time": string,"in_distance_m": number,"in_drift_seconds": number,"in_geofence": string,"in_has_selfie": boolean,"in_punch_id": string,"in_received_at": string,"in_recorded_at": string,"in_source": string,"in_time_source": string,"last_correction_reason": string,"last_decision": string,"last_decision_at": string,"last_decision_reason": string,"late_minutes": number,"line_id": string,"needs_review": boolean,"ot_minutes": number,"out_accuracy_m": number,"out_device_time": string,"out_distance_m": number,"out_drift_seconds": number,"out_geofence": string,"out_has_selfie": boolean,"out_punch_id": string,"out_received_at": string,"out_recorded_at": string,"out_source": string,"out_time_source": string,"post_name": string,"post_unit": string,"running": boolean,"scheduled_minutes": number,"shift_assignment_id": string,"site_id": string,"site_name": string,"staff_id": string,"starts_at": string,"status": string,"work_date": string,"work_unit_id": string,"worked_minutes": number,"worker_id": string,"worker_name": string
            }[]
                           },
"training_counts":
{ Args: { "p_organisation_id": string }; Returns: {
              "course_id": string,"done": number,"late": number,"open": number,"waiting": number
            }[]
                           },
"training_said_done":
{ Args: { "p_assignment_id": string,"p_note"?: string,"p_organisation_id": string }; Returns: undefined
                           },
"two_step_apply_my_reset":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"two_step_code_right":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"two_step_code_wrong":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"two_step_confirm_email":
{ Args: { "p_code": string }; Returns: boolean
                           },
"two_step_device_notices":
{ Args: Record<PropertyKey, never>; Returns: {
              "event_id": string,"kind": string,"user_id": string
            }[]
                           },
"two_step_email_code_issue":
{ Args: { "p_code_hash": string,"p_user_id": string }; Returns: string
                           },
"two_step_lock_notices":
{ Args: Record<PropertyKey, never>; Returns: {
              "lock_id": string,"locked_until": string,"user_id": string
            }[]
                           },
"two_step_owner_emails":
{ Args: { "p_organisation_id": string }; Returns: string[]
                           },
"two_step_people":
{ Args: { "p_user_id": string }; Returns: {
              "email": string,"is_person": boolean,"person_name": string
            }[]
                           },
"two_step_start_clean":
{ Args: Record<PropertyKey, never>; Returns: number
                           },
"two_step_support_reset_cancel":
{ Args: { "p_cancel_hash": string,"p_reset_id": string }; Returns: string
                           },
"two_step_support_reset_confirm":
{ Args: { "p_cancel_hash": string,"p_confirm_hash": string,"p_reset_id": string }; Returns: {
              "due_at": string,"email": string,"user_id": string
            }[]
                           },
"two_step_support_reset_issue":
{ Args: { "p_confirm_hash": string,"p_reset_id": string }; Returns: {
              "confirm_by": string,"email": string
            }[]
                           },
"two_step_support_reset_lookup":
{ Args: { "p_hash": string,"p_reset_id": string }; Returns: {
              "due_at": string,"email": string,"step": string
            }[]
                           },
"two_step_support_resets_due":
{ Args: Record<PropertyKey, never>; Returns: string[]
                           },
"two_step_team":
{ Args: { "p_organisation_id": string }; Returns: {
              "can_reset": boolean,"due_at": string,"is_on": boolean,"user_id": string
            }[]
                           },
"two_step_try_code":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"two_step_turn_off":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"two_step_turn_on":
{ Args: Record<PropertyKey, never>; Returns: boolean
                           },
"unanswered_letters":
{ Args: { "p_late"?: boolean,"p_limit"?: number,"p_name"?: string,"p_organisation_id": string }; Returns: Json
                           },
"unbilled_inputs":
{ Args: { "p_client_ids"?: (string)[],"p_organisation_id": string,"p_up_to": string }; Returns: Json
                           },
"undo_billing_write_off":
{ Args: { "p_organisation_id": string,"p_reason": string,"p_write_off_id": string }; Returns: Json
                           },
"undo_cancel_subscription":
{ Args: { "p_organisation_id": string }; Returns: string
                           },
"undo_equipment":
{ Args: { "p_item_id": string,"p_organisation_id": string,"p_reason": string,"p_seen": number,"p_worker_id"?: string }; Returns: undefined
                           },
"unlink_hand_payments":
{ Args: { "p_line_id": string,"p_organisation_id": string,"p_reason": string }; Returns: undefined
                           },
"unlink_manager_clock_link":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: undefined
                           },
"unlock_worker_sign_in":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: string
                           },
"unmark_expense_paid_outside":
{ Args: { "p_claim_id": string,"p_organisation_id": string,"p_reason": string }; Returns: Json
                           },
"unpriced_days":
{ Args: { "p_from": string,"p_organisation_id": string,"p_to": string }; Returns: {
              "client_id": string,"contract_id": string,"month": string,"site_id": string,"waiting_days": number,"written_off_days": number
            }[]
                           },
"unused_supplier_bill_files":
{ Args: { "p_limit"?: number }; Returns: {
              "file_id": string,"storage_path": string
            }[]
                           },
"update_custom_role":
{ Args: { "p_areas"?: (string)[],"p_custom_role_id": string,"p_lira_enabled"?: boolean,"p_name": string,"p_organisation_id": string,"p_packs": (Database["public"]['Enums']["membership_role"])[] }; Returns: undefined
                           },
"update_draft_contract":
{ Args: { "p_contract": Json,"p_contract_id": string,"p_organisation_id": string,"p_site_ids"?: (string)[] }; Returns: string
                           },
"update_job_applicant":
{ Args: { "p_applicant_id": string,"p_email"?: string,"p_first_name": string,"p_last_name": string,"p_organisation_id": string,"p_phone"?: string,"p_summary"?: string }; Returns: undefined
                           },
"update_project_risk":
{ Args: { "p_expected_seq": number,"p_impact"?: string,"p_likelihood"?: string,"p_mitigation"?: string,"p_organisation_id": string,"p_owner_membership_id"?: string,"p_reason": string,"p_risk_id": string,"p_severity"?: string,"p_status": string }; Returns: Json
                           },
"vat_rate_on":
{ Args: { "p_on": string,"p_organisation_id": string }; Returns: {
              "effective_from": string,"effective_to": string,"id": string,"rate_bps": number
            }[]
                           },
"verify_payroll_relief":
{ Args: { "p_decision": string,"p_declaration_id": string,"p_note"?: string,"p_organisation_id": string }; Returns: string
                           },
"void_contractor_batch":
{ Args: { "p_batch_id": string,"p_not_uploaded": boolean,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"void_set_off_agreement":
{ Args: { "p_agreement_id": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"void_statutory_payment":
{ Args: { "p_organisation_id": string,"p_payment_id": string,"p_reason": string }; Returns: string
                           },
"void_supplier_batch":
{ Args: { "p_batch_id": string,"p_not_uploaded": boolean,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"void_vat_withholding_proof":
{ Args: { "p_id": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"void_wht_credit_note":
{ Args: { "p_id": string,"p_organisation_id": string,"p_reason": string }; Returns: string
                           },
"weekly_attention":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"withdraw_bank_verification":
{ Args: { "p_organisation_id": string,"p_verification_id": string }; Returns: {
              "created_at": string,
"decided_by": string | null,
"decision": string,
"hold_ends_at": string | null,
"id": string,
"note": string | null,
"notified_at": string | null,
"organisation_id": string,
"reminded_at": string | null,
"verification_id": string
            }
                          SetofOptions: {
        from: "*"
        to: "bank_verification_decisions"
        isOneToOne: true
        isSetofReturn: false
      } },
"withdraw_expense_claim":
{ Args: { "p_claim_id": string,"p_organisation_id": string }; Returns: Json
                           },
"withdraw_goal":
{ Args: { "p_goal_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"withdraw_letter":
{ Args: { "p_letter_id": string,"p_organisation_id": string,"p_reason": string,"p_wrong_person"?: boolean }; Returns: undefined
                           },
"withdraw_offer":
{ Args: { "p_offer_id": string,"p_organisation_id": string,"p_reason": string,"p_wrong_address"?: boolean }; Returns: undefined
                           },
"withdraw_org_bank_account":
{ Args: { "p_id": string,"p_organisation_id": string }; Returns: string
                           },
"withdraw_purchase_request":
{ Args: { "p_organisation_id": string,"p_request_id": string }; Returns: undefined
                           },
"withdraw_shift_claim":
{ Args: { "p_claim_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"withdraw_shift_offer":
{ Args: { "p_offer_id": string,"p_organisation_id": string }; Returns: undefined
                           },
"withdraw_staff_query":
{ Args: { "p_organisation_id": string,"p_query_id": string,"p_reason": string }; Returns: string
                           },
"withdraw_worker_consent":
{ Args: { "p_kind": string,"p_organisation_id": string }; Returns: boolean
                           },
"work_rule_versions":
{ Args: { "p_organisation_id": string }; Returns: {
              "block_over_cap": boolean,
"break_after_minutes": number,
"break_billing": string,
"break_minutes": number,
"break_mode": string,
"break_paid": boolean,
"cap_day_minutes": number | null,
"cap_night_minutes": number | null,
"created_at": string,
"created_by": string | null,
"effective_from": string,
"id": string,
"organisation_id": string,
"ot_after_minutes": number | null,
"ot_holiday_bps": number | null,
"ot_rest_day_bps": number | null,
"ot_weekday_bps": number | null,
"seq": number,
"warn_rest_day": boolean
            }[]
                          SetofOptions: {
        from: "*"
        to: "work_rules"
        isOneToOne: false
        isSetofReturn: true
      } },
"worker_bank_details_as_of":
{ Args: { "p_at"?: string,"p_organisation_id": string,"p_worker_id": string }; Returns: {
              "account_name": string,"bank_account_enc": string,"bank_account_last4": string,"bank_code": string,"bank_detail_change_id": string,"bank_name": string
            }[]
                           },
"worker_cost_split_view":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"worker_details_lookup":
{ Args: { "p_token": string }; Returns: {
              "check_kind": string,"link_id": string,"organisation_id": string,"organisation_name": string,"sections": (string)[],"state": string
            }[]
                           },
"worker_document_file":
{ Args: { "p_document_id": string,"p_organisation_id": string,"p_own"?: boolean }; Returns: {
              "file_ext": string,"mime_type": string,"size_bytes": number,"storage_path": string
            }[]
                           },
"worker_invite_lookup":
{ Args: { "p_token": string }; Returns: {
              "auth_user_id": string,"company_code": string,"first_name": string,"invite_id": string,"last_name": string,"organisation_id": string,"organisation_name": string,"staff_id": string,"state": string,"worker_id": string
            }[]
                           },
"worker_line_manager_contact":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: {
              "email": string,"name": string,"user_id": string
            }[]
                           },
"worker_lira_company_usage":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"worker_lira_names_in":
{ Args: { "p_organisation_id": string,"p_texts": (string)[],"p_worker_id": string }; Returns: {
              "kind": string,"name": string,"truncated": boolean
            }[]
                           },
"worker_lira_state":
{ Args: { "p_organisation_id": string }; Returns: Json
                           },
"worker_pay_open":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: Json
                           },
"worker_sign_in_begin":
{ Args: { "p_company_code": string,"p_ip_key": string,"p_staff_id": string }; Returns: {
              "alert_organisation_id": string,"auth_user_id": string,"begun_at": string,"holds_on_failure": boolean,"locks_on_failure": boolean,"organisation_id": string,"outcome": string,"pin_hash": string,"worker_id": string
            }[]
                           },
"worker_sign_in_finish":
{ Args: { "p_begun_at"?: string,"p_ip_key": string,"p_ok": boolean,"p_worker_id": string }; Returns: {
              "alert_organisation_id": string,"outcome": string
            }[]
                           },
"worker_sign_in_status":
{ Args: { "p_organisation_id": string,"p_worker_id": string }; Returns: {
              "failed_attempts": number,"has_login": boolean,"held_at": string,"last_sign_in_at": string,"locked_until": string,"pin_set_at": string
            }[]
                           },
"write_off_unpriced_days":
{ Args: { "p_contract_id": string,"p_from": string,"p_organisation_id": string,"p_post_id"?: string,"p_reason": string,"p_to": string }; Returns: Json
                           }
          }
          Enums: {
            "bank_detail_change_status": "pending"|"approved"|"rejected"|"applied"|"cancelled","bank_lookup_purpose": "company_bank"|"worker_bank"|"worker_check","bank_lookup_status": "pending"|"resolved"|"not_found"|"failed","bank_name_check": "match"|"near"|"no_match"|"not_checked","employment_type": "permanent"|"contract"|"casual"|"daily","import_batch_status": "uploaded"|"validated"|"committed"|"cancelled","import_row_status": "ready"|"held"|"fixed"|"imported","membership_role": "owner"|"admin"|"hr"|"finance"|"ops_manager"|"line_manager"|"worker"|"client_approver"|"super_admin"|"custom"|"projects","org_bank_account_status": "pending"|"approved"|"active"|"retired"|"rejected"|"cancelled","owner_change_kind": "add"|"invite"|"remove"|"demote","owner_change_status": "pending"|"approved"|"rejected"|"cancelled","pay_type": "monthly"|"daily"|"hourly","staff_id_correction_status": "pending"|"approved"|"rejected"|"cancelled","worker_category": "full_time"|"part_time"|"intern"|"corps_member"|"volunteer"|"consultant"|"board","worker_change_request_status": "open"|"done"|"declined","worker_change_topic": "name"|"phone"|"email"|"next_of_kin"|"nin"|"tax_pension"|"work"|"other","worker_status": "active"|"ended"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            "bank_detail_change_status": ["pending", "approved", "rejected", "applied", "cancelled"],"bank_lookup_purpose": ["company_bank", "worker_bank", "worker_check"],"bank_lookup_status": ["pending", "resolved", "not_found", "failed"],"bank_name_check": ["match", "near", "no_match", "not_checked"],"employment_type": ["permanent", "contract", "casual", "daily"],"import_batch_status": ["uploaded", "validated", "committed", "cancelled"],"import_row_status": ["ready", "held", "fixed", "imported"],"membership_role": ["owner", "admin", "hr", "finance", "ops_manager", "line_manager", "worker", "client_approver", "super_admin", "custom", "projects"],"org_bank_account_status": ["pending", "approved", "active", "retired", "rejected", "cancelled"],"owner_change_kind": ["add", "invite", "remove", "demote"],"owner_change_status": ["pending", "approved", "rejected", "cancelled"],"pay_type": ["monthly", "daily", "hourly"],"staff_id_correction_status": ["pending", "approved", "rejected", "cancelled"],"worker_category": ["full_time", "part_time", "intern", "corps_member", "volunteer", "consultant", "board"],"worker_change_request_status": ["open", "done", "declined"],"worker_change_topic": ["name", "phone", "email", "next_of_kin", "nin", "tax_pension", "work", "other"],"worker_status": ["active", "ended"]
          }
        }
} as const
