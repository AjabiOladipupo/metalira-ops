"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import {
  billBatchDownloadSpec,
  billBatchPaidSpec,
  billBatchVoidSpec,
  billBounceSpec,
  billFileMakeSpec,
  decideBillSpec,
} from "./bill-payments";

/**
 * Server Actions for paying supplier bills (slice 6.3b). Each goes through `mutate()`; registered in
 * src/server/capabilities/registry.ts, all `agent: false`.
 */
export type BillPayState = { ok: boolean; message: string; url?: string } | null;

async function save<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
  done: string,
): Promise<BillPayState> {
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
      "bills.pay_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
  revalidatePath("/app/costs/bills", "layout");
  const url = (result as { url?: string } | null)?.url;
  return { ok: true, message: done, ...(url ? { url } : {}) };
}

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function decideBillAction(_prev: BillPayState, form: FormData) {
  const decision = text(form, "decision");
  return save(
    decideBillSpec,
    { billId: text(form, "billId"), decision, note: text(form, "note") },
    decision === "approve" ? "Approved." : "Rejected.",
  );
}

export async function billFileMakeAction(_prev: BillPayState, form: FormData) {
  const items = form.getAll("billId").map((billId) => ({
    billId: String(billId),
    amount: text(form, `amount:${String(billId)}`),
  }));
  return save(billFileMakeSpec, { items }, "Bank file made. Download it below.");
}

export async function billBatchDownloadAction(_prev: BillPayState, form: FormData) {
  return save(
    billBatchDownloadSpec,
    { batchId: text(form, "batchId"), reason: text(form, "reason") },
    "Ready. The link works for 60 seconds.",
  );
}

export async function billBatchVoidAction(_prev: BillPayState, form: FormData) {
  return save(
    billBatchVoidSpec,
    {
      batchId: text(form, "batchId"),
      reason: text(form, "reason"),
      notUploaded: form.get("notUploaded") === "on",
    },
    "File voided. The bills can go in a new one.",
  );
}

export async function billBatchPaidAction(_prev: BillPayState, form: FormData) {
  return save(
    billBatchPaidSpec,
    { batchId: text(form, "batchId"), paidOn: text(form, "paidOn") },
    "Marked paid.",
  );
}

export async function billBounceAction(_prev: BillPayState, form: FormData) {
  return save(
    billBounceSpec,
    { paymentId: text(form, "paymentId"), reason: text(form, "reason") },
    "Saved. The bill needs approving again.",
  );
}
