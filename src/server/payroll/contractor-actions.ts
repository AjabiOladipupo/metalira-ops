"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import { getSession } from "@/server/identity/session";

import {
  contractorAccountDecisionSpec,
  contractorAccountSpec,
  contractorBounceSpec,
  contractorDownloadSpec,
  contractorFileSpec,
  contractorPaidSpec,
  contractorPaymentDecisionSpec,
  contractorPaymentSpec,
  contractorSpec,
  contractorVoidSpec,
  contractorsSwitchSpec,
} from "./contractors";
import { notifyContractorAccount } from "./contractor-notices";

export type ContractorActionState = { ok: boolean; message: string; url?: string } | null;

const FAILED = "That was not saved. Try again in a minute.";

async function save<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
  done: string,
  then?: (organisationId: string, result: R) => Promise<unknown>,
): Promise<ContractorActionState> {
  let result: R;
  try {
    result = (await mutate(spec, input)) as R;
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        return { ok: false, message: Object.values(error.fieldErrors)[0] ?? error.message };
      }
    }
    console.error(
      "contractors.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
  if (then) {
    const organisationId = (await getSession())?.active?.organisationId;
    if (organisationId) after(() => then(organisationId, result));
  }
  revalidatePath("/app/payroll/contractors", "layout");
  revalidatePath("/app/settings/contractors");
  const url = (result as { url?: string } | null)?.url;
  return { ok: true, message: done, ...(url ? { url } : {}) };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function contractorsSwitchAction(_prev: ContractorActionState, form: FormData) {
  const enabled = text(form, "enabled") === "on";
  return save(contractorsSwitchSpec, { enabled }, enabled ? "Switched on." : "Switched off.");
}

export async function contractorAction(_prev: ContractorActionState, form: FormData) {
  return save(
    contractorSpec,
    {
      contractorId: text(form, "contractorId"),
      name: text(form, "name"),
      kind: text(form, "kind"),
      resident: text(form, "resident") === "yes",
      state: text(form, "state"),
      tin: text(form, "tin"),
      archived: form.get("archived") === "on",
    },
    "Saved.",
  );
}

export async function contractorAccountAction(_prev: ContractorActionState, form: FormData) {
  return save(
    contractorAccountSpec,
    {
      contractorId: text(form, "contractorId"),
      bankCode: text(form, "bankCode"),
      accountNumber: text(form, "accountNumber"),
      accountName: text(form, "accountName"),
      reason: text(form, "reason"),
    },
    "Saved. A second person needs to approve it.",
    (organisationId, r) => notifyContractorAccount(organisationId, r.changeId, "requested"),
  );
}

export async function contractorAccountDecisionAction(
  _prev: ContractorActionState,
  form: FormData,
) {
  const decision = text(form, "decision");
  const changeId = text(form, "changeId");
  return save(
    contractorAccountDecisionSpec,
    { changeId, decision, note: text(form, "note") },
    decision === "approve" ? "Approved. It can be paid in 72 hours." : "Done.",
    decision === "approve"
      ? (organisationId) => notifyContractorAccount(organisationId, changeId, "approved")
      : undefined,
  );
}

export async function contractorPaymentAction(_prev: ContractorActionState, form: FormData) {
  return save(
    contractorPaymentSpec,
    {
      contractorId: text(form, "contractorId"),
      description: text(form, "description"),
      service: text(form, "service"),
      payOn: text(form, "payOn"),
      gross: text(form, "gross"),
      vat: text(form, "vat"),
    },
    "Saved. A second person needs to approve it.",
  );
}

export async function contractorPaymentDecisionAction(
  _prev: ContractorActionState,
  form: FormData,
) {
  return save(
    contractorPaymentDecisionSpec,
    {
      paymentId: text(form, "paymentId"),
      decision: text(form, "decision"),
      note: text(form, "note"),
    },
    "Done.",
  );
}

export async function contractorFileAction(_prev: ContractorActionState, form: FormData) {
  return save(
    contractorFileSpec,
    { paymentIds: form.getAll("paymentId").map(String) },
    "Bank file made. Download it below.",
  );
}

export async function contractorDownloadAction(_prev: ContractorActionState, form: FormData) {
  return save(
    contractorDownloadSpec,
    { batchId: text(form, "batchId"), reason: text(form, "reason") },
    "Your download is ready.",
  );
}

export async function contractorVoidAction(_prev: ContractorActionState, form: FormData) {
  return save(
    contractorVoidSpec,
    {
      batchId: text(form, "batchId"),
      reason: text(form, "reason"),
      notUploaded: form.get("notUploaded") === "on",
    },
    "Voided. The payments are approved again.",
  );
}

export async function contractorPaidAction(_prev: ContractorActionState, form: FormData) {
  return save(
    contractorPaidSpec,
    { batchId: text(form, "batchId"), paidOn: text(form, "paidOn") },
    "Marked paid.",
  );
}

export async function contractorBounceAction(_prev: ContractorActionState, form: FormData) {
  return save(
    contractorBounceSpec,
    { paymentId: text(form, "paymentId"), reason: text(form, "reason") },
    "Recorded. Enter the payment again when the account is right.",
  );
}
