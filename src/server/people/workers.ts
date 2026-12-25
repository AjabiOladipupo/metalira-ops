import "server-only";
import { refusalText } from "@/lib/refusals";
import { accessFromRole } from "@/lib/access";

import { randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import { PAY_EDITORS, canEditPay } from "@/lib/pay-access";
import type { ManagerRole } from "@/lib/roles";
import { takeCheckedName } from "@/server/billing/bank-lookup";
import { encryptPiiForDb, sealPii, type PiiContext } from "@/server/crypto/pii";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import type { Database, Json } from "@/types/db";

import { throwAttendanceRefusal } from "./attendance-refusal";
import {
  addPayRateSchema,
  cancelPayRateSchema,
  createWorkerSchema,
  endEmploymentSchema,
  toPayRateRecord,
  updateWorkerSchema,
} from "./schemas";
import { nextStaffId } from "./staff-id";
import { loadRetiredStaffIds } from "./staff-id-corrections";

/**
 * Server helpers for workers and their pay (slice 1.3). Each one goes through `mutate()`: the
 * role check, the Zod parse, then the write with the signed-in user's own client so RLS and the
 * database's own rules apply (row audit triggers, pay-rate versioning, line-manager loops).
 * Writes that touch several rows run in one SQL function: `create_worker`, `add_pay_rate`,
 * `cancel_pay_rate`, `end_employment`. Each is given the active organisation and touches only
 * its rows, so a user with a role in two companies can't reach the other one's workers (and the
 * app-level audit event can't land in the wrong company's log).
 *
 * Personal data is encrypted here, for the worker's row id, before it leaves the server
 * (src/server/crypto/pii.ts). Plaintext is never logged or audited: the database records which
 * personal data fields changed, never their values.
 */

/**
 * Who may add and edit workers (owner, admin, hr; docs/PHASE_1.md 1.3). Pay is narrower: owner
 * and hr only (`PAY_EDITORS`, owner decision 23 Nov 2026), so an admin adds a worker without pay.
 */
export const PEOPLE_EDITORS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
] as const satisfies readonly ManagerRole[];

const RENT_MESSAGE = "Only the owner or HR can change the declared rent.";

type Client = SupabaseClient<Database>;
/**
 * A workers update with money as a string of whole kobo: PostgREST casts it straight to bigint,
 * so it never passes through a JavaScript number (the generated type says `number`).
 */
type WorkerUpdate = Omit<
  Database["public"]["Tables"]["workers"]["Update"],
  "annual_rent_declared_kobo"
> & { annual_rent_declared_kobo?: string | null };

const WORKERS = "workers";

function piiContext(organisationId: string, rowId: string, column: string): PiiContext {
  return { organisationId, table: WORKERS, column, rowId };
}

const PAGE = 1000;

/** Every staff ID in the organisation, a page at a time (PostgREST caps one read at 1000). */
export async function loadStaffIds(supabase: Client, organisationId: string): Promise<string[]> {
  const ids: string[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("workers")
      .select("staff_id")
      .eq("organisation_id", organisationId)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read staff IDs: ${error.message}`);
    ids.push(...(data ?? []).map((row) => row.staff_id));
    if (!data || data.length < PAGE) break;
  }
  // IDs retired or reserved by staff ID corrections are never handed out again (slice 1.11).
  ids.push(...(await loadRetiredStaffIds(supabase, organisationId)));
  return ids;
}

/** True when another active worker in the organisation already has this phone number. */
async function phoneInUse(
  supabase: Client,
  organisationId: string,
  phone: string,
  exceptWorkerId: string | null,
): Promise<boolean> {
  let query = supabase
    .from("workers")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("phone", phone)
    .eq("status", "active")
    .limit(1);
  if (exceptWorkerId) query = query.neq("id", exceptWorkerId);
  const { data, error } = await query;
  if (error) throw new Error(`Could not check the phone number: ${error.message}`);
  return (data ?? []).length > 0;
}

/** Field errors for the database's own refusals; anything else is rethrown as a failure. */
function fromDbError(error: PostgrestError, fields: { effectiveFrom?: string } = {}): never {
  const effectiveFrom = fields.effectiveFrom ?? "effectiveFrom";
  const invalid = (field: string, message: string) => {
    throw new MutationError("invalid", message, { [field]: message });
  };
  const text = `${error.message} ${error.details ?? ""}`;
  throwAttendanceRefusal(error);
  switch (error.code) {
    case "42501":
      throw new MutationError("forbidden", "Your role can't make this change.");
    case "P0002":
      throw new MutationError("invalid", error.message);
    case "MLPOW":
      // Slice MC.1 (owner decision, 5 Dec 2026): never one's own pay rate. Slice MC.3 (money
      // review M1): nor the pay columns of one's own employee record (trigger workers_not_own_pay).
      throw new MutationError("forbidden", "This is your own pay, so someone else must change it.");
    case "MLFZ2":
      // Slice 5.10: the declared rent is the owner's or HR's to change (workers_rent_declared_guard).
      throw new MutationError("forbidden", RENT_MESSAGE, { annualRentDeclared: RENT_MESSAGE });
    case "MLCHU": {
      // Slice 14.6 (security re-check N1): the address decides whom a chat report is about.
      const message = refusalText("MLCHU") ?? error.message;
      throw new MutationError("forbidden", message, { email: message });
    }
    case "MLPI0":
      // Slice 3.6: the allowance refusals keep their own words.
      throw new MutationError("forbidden", refusalText("MLPI0") ?? error.message);
    case "MLPI3":
    case "MLPI4":
      return invalid("allowances", refusalText(error.code) ?? error.message);
    case "MLLM1":
      return invalid("lineManagerWorkerId", error.message);
    case "MLLM2":
      return invalid("lineManagerMembershipId", error.message);
    case "MLPR1":
    case "MLPR2":
    case "MLPR3":
    case "MLPRG":
      return invalid(effectiveFrom, error.message);
    case "23P01":
      return invalid(effectiveFrom, "This pay rate overlaps another version for the same dates.");
    case "23505":
      if (text.includes("workers_staff_id_key")) {
        return invalid("staffId", "Another employee already has this staff ID.");
      }
      break;
    case "MLSI3":
      return invalid("staffId", error.message);
    case "MLBL3":
    case "MLBL4":
    case "MLBL5":
    case "MLBL6":
    case "MLBL7":
    case "MLBLT":
      return invalid("bankAccountNumber", error.message);
    // BK.1 review M1: the request's code must be the one its bank name means.
    case "MLBKC":
      return invalid("bankCode", error.message);
    case "23503":
      if (text.includes("department"))
        return invalid("departmentId", "That department wasn't found.");
      if (text.includes("line_manager_worker")) {
        return invalid("lineManagerWorkerId", "That line manager wasn't found.");
      }
      if (text.includes("line_manager_membership")) {
        return invalid("lineManagerMembershipId", "That line manager wasn't found.");
      }
      break;
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

// ---------------------------------------------------------------------------
// createWorker
// ---------------------------------------------------------------------------

export interface CreatedWorker {
  id: string;
  staffId: string;
  staffIdGenerated: boolean;
  supervisorClockIn: boolean;
  /** Bank details were given: they wait as a bank-detail change for a second approver. */
  bankDetailsPending: boolean;
}

/** Generated staff IDs are retried this many times when another save takes the same ID. */
const STAFF_ID_ATTEMPTS = 3;

export const createWorkerSpec: MutationSpec<typeof createWorkerSchema, CreatedWorker> = {
  area: "people",
  module: "people",
  schema: createWorkerSchema,
  roles: PEOPLE_EDITORS,
  run: async ({ supabase, organisationId, role, access = accessFromRole(role), data }) => {
    if (data.payType && !canEditPay(access)) {
      throw new MutationError("forbidden", "Only the owner or HR can set pay.", {
        payType: "Only the owner or HR can set pay. Leave pay blank; HR adds it later.",
      });
    }
    // Slice 5.10 (security review round 2, M1): declared rent changes PAYE (rent relief), so only
    // the owner or HR set it; the database refuses anyone else too (workers_rent_declared_guard).
    if (
      data.annualRentDeclared !== null &&
      data.annualRentDeclared !== undefined &&
      data.annualRentDeclared !== 0n &&
      !canEditPay(access)
    ) {
      throw new MutationError("forbidden", RENT_MESSAGE, { annualRentDeclared: RENT_MESSAGE });
    }
    const id = randomUUID();
    const ctx = (column: string) => piiContext(organisationId, id, column);

    // Bank details carry the bank's account name, from the caller's own lookup (slice 2.3b),
    // compared with the names being saved.
    const checked =
      data.bankCode && data.bankAccountNumber && data.bankLookupId
        ? await takeCheckedName(supabase, {
            organisationId,
            lookupId: data.bankLookupId,
            purpose: "worker_bank",
            workerId: null,
            bankCode: data.bankCode,
            accountNumber: data.bankAccountNumber,
            expected: { kind: "person", firstName: data.firstName, lastName: data.lastName },
            reason: data.nameCheckReason,
          })
        : null;
    const bank =
      checked && data.bankAccountNumber
        ? sealPii(data.bankAccountNumber, ctx("bank_account_enc"))
        : null;
    const rsa = data.rsaPin ? sealPii(data.rsaPin, ctx("rsa_pin_enc")) : null;
    const supervisorClockIn =
      data.supervisorClockIn ||
      (data.phone !== null && (await phoneInUse(supabase, organisationId, data.phone, null)));

    const worker = {
      id,
      organisation_id: organisationId,
      first_name: data.firstName,
      last_name: data.lastName,
      phone: data.phone,
      email: data.email,
      job_title: data.jobTitle,
      department_id: data.departmentId,
      line_manager_worker_id: data.lineManagerWorkerId,
      line_manager_membership_id: data.lineManagerMembershipId,
      employment_type: data.employmentType,
      category: data.category,
      start_date: data.startDate,
      bank_name: checked?.bankName ?? null,
      account_name: checked?.accountName ?? null,
      bank_account_enc: bank?.enc ?? null,
      bank_account_last4: bank?.last4 ?? null,
      // Read by create_worker for the bank-detail request it raises (never written to workers).
      bank_code: checked?.bankCode ?? null,
      bank_lookup_id: checked ? data.bankLookupId : null,
      bank_account_digest: checked?.digest ?? null,
      name_check: checked?.nameCheck ?? null,
      name_check_reason: checked?.reason ?? null,
      nin_enc: data.nin ? encryptPiiForDb(data.nin, ctx("nin_enc")) : null,
      tin: data.tin,
      tax_state: data.taxState,
      pfa_name: data.pfaName,
      rsa_pin_enc: rsa?.enc ?? null,
      rsa_pin_last4: rsa?.last4 ?? null,
      nhf_opt_in: data.nhfOptIn,
      annual_rent_declared_kobo: data.annualRentDeclared?.toString() ?? null,
      next_of_kin_name: data.nextOfKinName,
      next_of_kin_phone: data.nextOfKinPhone,
      supervisor_clock_in: supervisorClockIn,
    } satisfies Record<string, Json>;

    const payRate = data.payType
      ? toPayRateRecord(
          data.payType,
          data,
          data.payEffectiveFrom ?? data.startDate,
          data.allowances,
        )
      : null;

    for (let attempt = 1; ; attempt += 1) {
      const staffIdGenerated = data.staffId === null;
      const staffId = data.staffId ?? nextStaffId(await loadStaffIds(supabase, organisationId));
      const { error } = await supabase.rpc("create_worker", {
        // Bank details entered here wait for a second approver (slice 1.7): the database
        // always raises them as a pending bank-detail change instead of writing them to the
        // worker.
        p_worker: { ...worker, staff_id: staffId },
        p_pay_rate: payRate ?? undefined,
      });
      if (!error) {
        return {
          id,
          staffId,
          staffIdGenerated,
          supervisorClockIn,
          bankDetailsPending: bank !== null,
        };
      }

      const takenByRace =
        staffIdGenerated &&
        ((error.code === "23505" && error.message.includes("workers_staff_id_key")) ||
          error.code === "MLSI3");
      if (!takenByRace || attempt >= STAFF_ID_ATTEMPTS) {
        fromDbError(error, { effectiveFrom: "payEffectiveFrom" });
      }
    }
  },
};

/** Adds a worker, with their first pay rate when one is given. */
export function createWorker(input: unknown): Promise<CreatedWorker> {
  return mutate(createWorkerSpec, input);
}

// ---------------------------------------------------------------------------
// updateWorker
// ---------------------------------------------------------------------------

/** A worker's line manager: a worker or a manager-app user (membership), never both. */
export interface LineManagerRef {
  workerId: string | null;
  membershipId: string | null;
}

/** Department and line manager of one worker, by id: the part of the mapping this form edits. */
export interface EditedMapping {
  departmentId: string | null;
  lineManager: LineManagerRef;
}

/**
 * A line manager change saved through "Edit details", so the new line manager can be told by
 * email as the mapping panel does (src/server/people/mapping-notify.ts). Ids only: names are
 * looked up after the response.
 */
export interface LineManagerEdit {
  workerId: string;
  organisationId: string;
  /** The signed-in user who saved it. */
  actorUserId: string;
  before: EditedMapping;
  after: EditedMapping;
}

export interface UpdatedWorker {
  id: string;
  changed: boolean;
  /** Set when the save changed the line manager; null otherwise. */
  lineManagerChange: LineManagerEdit | null;
}

/** True when two line managers are the same person (both empty counts as the same). */
export function sameLineManager(a: LineManagerRef, b: LineManagerRef): boolean {
  return a.workerId === b.workerId && a.membershipId === b.membershipId;
}

/** The worker's department and line manager as they stand, before an edit. */
async function loadEditedMapping(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<EditedMapping | null> {
  const { data, error } = await supabase
    .from("workers")
    .select("department_id, line_manager_worker_id, line_manager_membership_id")
    .eq("organisation_id", organisationId)
    .eq("id", workerId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the line manager: ${error.code}`);
  if (!data) return null;
  return {
    departmentId: data.department_id ?? null,
    lineManager: {
      workerId: data.line_manager_worker_id ?? null,
      membershipId: data.line_manager_membership_id ?? null,
    },
  };
}

export const updateWorkerSpec: MutationSpec<typeof updateWorkerSchema, UpdatedWorker> = {
  area: "people",
  module: "people",
  schema: updateWorkerSchema,
  roles: PEOPLE_EDITORS,
  run: async ({ supabase, organisationId, userId, role, access = accessFromRole(role), data }) => {
    const id = data.workerId;
    const ctx = (column: string) => piiContext(organisationId, id, column);
    const patch: WorkerUpdate = {};

    if (data.firstName !== undefined) patch.first_name = data.firstName;
    if (data.lastName !== undefined) patch.last_name = data.lastName;
    if (data.phone !== undefined) patch.phone = data.phone;
    if (data.email !== undefined) patch.email = data.email;
    if (data.jobTitle !== undefined) patch.job_title = data.jobTitle;
    if (data.departmentId !== undefined) patch.department_id = data.departmentId;
    if (data.employmentType !== undefined) patch.employment_type = data.employmentType;
    if (data.category !== undefined) patch.category = data.category;
    if (data.startDate !== undefined) patch.start_date = data.startDate;
    if (data.tin !== undefined) patch.tin = data.tin;
    if (data.taxState !== undefined) patch.tax_state = data.taxState;
    if (data.pfaName !== undefined) patch.pfa_name = data.pfaName;
    if (data.nhfOptIn !== undefined) patch.nhf_opt_in = data.nhfOptIn;
    if (data.nextOfKinName !== undefined) patch.next_of_kin_name = data.nextOfKinName;
    if (data.nextOfKinPhone !== undefined) patch.next_of_kin_phone = data.nextOfKinPhone;
    if (data.supervisorClockIn !== undefined) patch.supervisor_clock_in = data.supervisorClockIn;
    if (data.usualWorkDays !== undefined) patch.usual_work_days = data.usualWorkDays;
    if (data.annualRentDeclared !== undefined) {
      if (canEditPay(access)) {
        patch.annual_rent_declared_kobo = data.annualRentDeclared?.toString() ?? null;
      } else {
        // Slice 5.10 (security review round 2, M1): an admin's form sends the rent it was shown;
        // unchanged, it is left out of the update; changed, it is refused.
        const { data: current, error: rentError } = await supabase
          .from("workers")
          .select("annual_rent_declared_kobo::text")
          .eq("organisation_id", organisationId)
          .eq("id", id)
          .maybeSingle();
        if (rentError) throw new Error(`Could not read the declared rent: ${rentError.code}`);
        const was = (current as { annual_rent_declared_kobo: string | null } | null)
          ?.annual_rent_declared_kobo;
        const now = data.annualRentDeclared?.toString() ?? null;
        if ((was ?? null) !== now) {
          throw new MutationError("forbidden", RENT_MESSAGE, { annualRentDeclared: RENT_MESSAGE });
        }
      }
    }

    // One line manager: naming one clears the other.
    if (data.lineManagerWorkerId !== undefined || data.lineManagerMembershipId !== undefined) {
      patch.line_manager_worker_id = data.lineManagerWorkerId ?? null;
      patch.line_manager_membership_id = data.lineManagerWorkerId
        ? null
        : (data.lineManagerMembershipId ?? null);
    }

    if (data.nin !== undefined) {
      patch.nin_enc = data.nin === null ? null : encryptPiiForDb(data.nin, ctx("nin_enc"));
    }
    if (data.rsaPin !== undefined) {
      const rsa = data.rsaPin === null ? null : sealPii(data.rsaPin, ctx("rsa_pin_enc"));
      patch.rsa_pin_enc = rsa?.enc ?? null;
      patch.rsa_pin_last4 = rsa?.last4 ?? null;
    }

    // A phone shared with another worker means a supervisor clocks this worker in.
    if (patch.phone && (await phoneInUse(supabase, organisationId, patch.phone, id))) {
      patch.supervisor_clock_in = true;
    }

    if (Object.keys(patch).length === 0) return { id, changed: false, lineManagerChange: null };

    // The line manager before the save, so a change can be told to the new one (as the mapping
    // panel does). Read only when the form sends a line manager.
    const touchesLineManager = "line_manager_worker_id" in patch;
    const before = touchesLineManager
      ? await loadEditedMapping(supabase, organisationId, id)
      : null;

    const { data: row, error } = await supabase
      .from("workers")
      .update(patch as Database["public"]["Tables"]["workers"]["Update"])
      .eq("id", id)
      .eq("organisation_id", organisationId)
      .select("id")
      .maybeSingle();
    if (error) fromDbError(error);
    if (!row) throw new MutationError("invalid", "That employee wasn't found.");

    let lineManagerChange: LineManagerEdit | null = null;
    if (before) {
      const after: EditedMapping = {
        departmentId:
          patch.department_id !== undefined ? (patch.department_id ?? null) : before.departmentId,
        lineManager: {
          workerId: patch.line_manager_worker_id ?? null,
          membershipId: patch.line_manager_membership_id ?? null,
        },
      };
      if (!sameLineManager(before.lineManager, after.lineManager)) {
        lineManagerChange = { workerId: id, organisationId, actorUserId: userId, before, after };
      }
    }
    return { id, changed: true, lineManagerChange };
  },
};

/** Changes a worker's details. Bank details and pay have their own flows; the staff ID is fixed. */
export function updateWorker(input: unknown): Promise<UpdatedWorker> {
  return mutate(updateWorkerSpec, input);
}

// ---------------------------------------------------------------------------
// addPayRate
// ---------------------------------------------------------------------------

export const addPayRateSpec: MutationSpec<typeof addPayRateSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: addPayRateSchema,
  roles: PAY_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("add_pay_rate", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_rate: {
        ...toPayRateRecord(data.payType, data, data.effectiveFrom, data.allowances),
      },
    });
    if (error) fromDbError(error);
    return { id };
  },
};

/**
 * Adds a pay version from `effectiveFrom` and closes the current one the day before. A version
 * already in force is never edited; the database refuses that too.
 */
export function addPayRate(input: unknown): Promise<{ id: string }> {
  return mutate(addPayRateSpec, input);
}

// ---------------------------------------------------------------------------
// cancelPayRate
// ---------------------------------------------------------------------------

export const cancelPayRateSpec: MutationSpec<typeof cancelPayRateSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: cancelPayRateSchema,
  roles: PAY_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("cancel_pay_rate", {
      p_organisation_id: organisationId,
      p_pay_rate_id: data.payRateId,
    });
    if (error) fromDbError(error, { effectiveFrom: "payRateId" });
    return { id: data.payRateId };
  },
};

/**
 * Cancels a scheduled pay version (one that has not started) and reopens the version before
 * it. A version in force, or one with a later version after it, is refused by the database.
 * To move a scheduled version, cancel it and add it again from the new date.
 */
export function cancelPayRate(input: unknown): Promise<{ id: string }> {
  return mutate(cancelPayRateSpec, input);
}

// ---------------------------------------------------------------------------
// endEmployment
// ---------------------------------------------------------------------------

export const endEmploymentSpec: MutationSpec<typeof endEmploymentSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: endEmploymentSchema,
  roles: PEOPLE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("end_employment", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_end_date: data.endDate,
    });
    if (error) fromDbError(error, { effectiveFrom: "endDate" });
    return { id: data.workerId };
  },
  // The row changes are audited by trigger; this adds the reason, when one is given.
  event: ({ data }) => ({
    action: "people.employment_ended",
    entity: WORKERS,
    entityId: data.workerId,
    after: { end_date: data.endDate },
    reason: data.reason,
  }),
};

/** Ends a worker's employment and closes their open assignments on the last working day. */
export function endEmployment(input: unknown): Promise<{ id: string }> {
  return mutate(endEmploymentSpec, input);
}
