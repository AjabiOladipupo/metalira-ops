"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { NIGERIAN_STATES } from "@/lib/company";
import { DOCUMENT_ACCEPT, DOCUMENT_TYPE_HINT, checkChosenFile } from "@/lib/contract-documents";
import { CONTRACTOR_KIND_LABELS } from "@/lib/contractors";
import { keepForm } from "@/lib/keep-form";
import { formatNaira, parseNairaToKobo, toKobo } from "@/lib/money";
import {
  BILL_CATEGORIES,
  BILL_CATEGORY_LABELS,
  BILL_INVOICE_BUCKET,
  FOREIGN_GOODS_NOTE,
  MIXED_WORK_NOTE,
  NO_VAT_FOREIGN_HINT,
  SELF_ACCOUNT_DUE,
  billRateBps,
  vatCanBeClaimed,
  type BillCategory,
} from "@/lib/suppliers/bills";
import { createBrowserSupabase } from "@/lib/supabase/client";
import {
  addBillAction,
  addSupplierAction,
  billFileAction,
  billVatAction,
  cancelBillAction,
  startBillFileAction,
  type BillActionState,
} from "@/server/revenue/bill-actions";

const INPUT = "h-11 w-full rounded-lg border border-line bg-background px-3 text-base";
const LABEL = "flex flex-col gap-1 text-sm font-medium";
const HINT = "m-0 text-sm font-normal";

function Said({ state }: { state: BillActionState }) {
  return state?.ok ? (
    <p role="status" className="m-0 text-sm font-medium">
      {state.message}
    </p>
  ) : (
    <FormAlert message={state?.message} />
  );
}

export function SupplierAddForm() {
  const [state, action] = useActionState(addSupplierAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <label className={LABEL}>
        Name
        <input name="name" required maxLength={100} className={INPUT} />
      </label>
      <label className={LABEL}>
        Kind of supplier (sets who gets the tax)
        <select name="kind" defaultValue="company" className={INPUT}>
          <option value="company">{CONTRACTOR_KIND_LABELS.company}</option>
          <option value="individual">{CONTRACTOR_KIND_LABELS.individual}</option>
        </select>
      </label>
      <label className={LABEL}>
        Resident in Nigeria?
        <select name="resident" defaultValue="yes" className={INPUT}>
          <option value="yes">Yes</option>
          <option value="no">No</option>
        </select>
      </label>
      <label className={LABEL}>
        State they live or are based in (needed unless a limited company or non-resident)
        <select name="state" defaultValue="" className={INPUT}>
          <option value="">Not set</option>
          {NIGERIAN_STATES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <label className={LABEL}>
        Tax number (TIN)
        <input name="tin" maxLength={20} className={INPUT} />
        <span className={HINT}>Without it the tax is doubled, up to 20%.</span>
      </label>
      <SubmitButton pendingLabel="Saving…">Add supplier</SubmitButton>
      <Said state={state} />
    </form>
  );
}

function kobo(value: string): bigint | null {
  try {
    const n = BigInt(parseNairaToKobo(value));
    return n >= 0n ? n : null;
  } catch {
    return null;
  }
}

export interface SupplierChoice {
  id: string;
  name: string;
  resident: boolean;
  hasTin: boolean;
}

export function BillForm({
  suppliers,
  vat,
  requests,
  requestRequired,
}: {
  requests: readonly { id: string; label: string }[];
  requestRequired: boolean;
  suppliers: readonly SupplierChoice[];
  vat: { vatRegistered: boolean; vatRegisteredFrom: string | null };
}) {
  const router = useRouter();
  const [supplierId, setSupplierId] = useState("");
  const [category, setCategory] = useState<BillCategory | "">("");
  const [amount, setAmount] = useState("");
  const [vatText, setVatText] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [hasFile, setHasFile] = useState(false);
  /** Null until the person chooses: then the default follows the invoice. */
  const [claim, setClaim] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const supplier = suppliers.find((s) => s.id === supplierId);
  const rate =
    supplier && category ? billRateBps(category, supplier.resident, supplier.hasTin) : null;
  const typed = category === "not_listed";
  const before = kobo(amount);
  const vatKobo = vatText.trim() === "" ? 0n : kobo(vatText);
  const foreign = supplier !== undefined && !supplier.resident;
  const mayClaim = (vatKobo ?? 0n) > 0n && invoiceDate !== "" && vatCanBeClaimed(vat, invoiceDate);
  const claimed = mayClaim && (claim ?? hasFile);

  async function submit(form: HTMLFormElement) {
    setError("");
    const data = new FormData(form);
    const file = data.get("file");
    let upload: { fileId: string; fileName: string } | null = null;
    setBusy(true);
    if (file instanceof File && file.size > 0 && file.name) {
      const chosen = checkChosenFile(file);
      if (!chosen.ok) {
        setBusy(false);
        setError(chosen.message);
        return;
      }
      const started = await startBillFileAction({ fileName: file.name, size: file.size });
      if (!started.ok) {
        setBusy(false);
        setError(started.message);
        return;
      }
      const uploaded = await createBrowserSupabase()
        .storage.from(BILL_INVOICE_BUCKET)
        .uploadToSignedUrl(started.path, started.token, file, { contentType: started.contentType });
      if (uploaded.error) {
        setBusy(false);
        setError("The upload didn't finish. Check your connection and try again.");
        return;
      }
      upload = { fileId: started.fileId, fileName: file.name };
    }
    const value = (name: string) => String(data.get(name) ?? "");
    const saved = await addBillAction({
      supplierId,
      invoiceNumber: value("invoiceNumber"),
      invoiceDate,
      dueDate: value("dueDate"),
      amount,
      vat: vatText,
      billFor: category,
      tax: typed ? value("tax") : "",
      taxReason: typed ? value("taxReason") : "",
      vatClaimable: claimed ? "yes" : "no",
      description: value("description"),
      fileId: upload?.fileId ?? "",
      fileName: upload?.fileName ?? "",
      purchaseRequestId: value("purchaseRequestId"),
    });
    setBusy(false);
    if (!saved?.ok) {
      setError(saved?.message ?? "That was not saved.");
      return;
    }
    router.push(`/app/costs/bills/${saved.id}`);
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
      className="flex max-w-md flex-col gap-3"
    >
      <label className={LABEL}>
        Supplier
        <select
          required
          value={supplierId}
          onChange={(e) => setSupplierId(e.target.value)}
          className={INPUT}
          data-kept
        >
          <option value="">Choose one</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {requests.length > 0 || requestRequired ? (
        <label className={LABEL}>
          Purchase request{requestRequired ? "" : " (optional)"}
          <select
            name="purchaseRequestId"
            required={requestRequired}
            defaultValue=""
            className={INPUT}
          >
            <option value="">{requestRequired ? "Choose one" : "None"}</option>
            {requests.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
          {requests.length === 0 ? (
            <span className={HINT}>No approved request yet. One is needed before this bill.</span>
          ) : null}
        </label>
      ) : null}
      <label className={LABEL}>
        Invoice number
        <input name="invoiceNumber" required maxLength={60} className={INPUT} />
      </label>
      <label className={LABEL}>
        Invoice date
        <input
          type="date"
          required
          value={invoiceDate}
          onChange={(e) => setInvoiceDate(e.target.value)}
          className={INPUT}
          data-kept
        />
      </label>
      <label className={LABEL}>
        Due date
        <input type="date" name="dueDate" required min={invoiceDate} className={INPUT} />
      </label>
      <label className={LABEL}>
        What the bill is for
        <select
          required
          value={category}
          onChange={(e) => setCategory(e.target.value as BillCategory)}
          className={INPUT}
          data-kept
        >
          <option value="">Choose one</option>
          {BILL_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {BILL_CATEGORY_LABELS[c]}
            </option>
          ))}
        </select>
      </label>
      {category === "goods_supplied" && supplier && !supplier.resident ? (
        <p className={HINT}>{FOREIGN_GOODS_NOTE}</p>
      ) : null}
      {category === "professional" || category === "construction" ? (
        <p className={HINT}>{MIXED_WORK_NOTE}</p>
      ) : null}
      <label className={LABEL}>
        Amount before VAT (₦)
        <input
          inputMode="decimal"
          required
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className={INPUT}
          data-kept
        />
      </label>
      <label className={LABEL}>
        VAT on the invoice (₦)
        <input
          inputMode="decimal"
          value={vatText}
          onChange={(e) => setVatText(e.target.value)}
          className={INPUT}
          data-kept
        />
      </label>
      {rate !== null ? (
        <p role="status" className="m-0 text-sm font-medium">
          {rate === 0 || before === null
            ? rate === 0
              ? "No tax is taken on this bill."
              : `Tax ${rate / 100}% of the amount before VAT.`
            : `Tax ${rate / 100}%: ${formatNaira(toKobo((before * BigInt(rate) + 5000n) / 10000n))}, taken when it is paid.`}
        </p>
      ) : null}
      {foreign && vatKobo !== null && vatKobo > 0n ? (
        <p role="status" className="m-0 text-sm font-medium">
          VAT to pay to the tax authority: {formatNaira(toKobo(vatKobo))}, {SELF_ACCOUNT_DUE}. It is
          not paid to this supplier.
        </p>
      ) : null}
      {foreign && vatKobo === 0n && before !== null ? (
        <p className={HINT}>{NO_VAT_FOREIGN_HINT}</p>
      ) : null}
      {typed ? (
        <>
          <label className={LABEL}>
            Tax to take (₦, leave empty for none)
            <input name="tax" inputMode="decimal" className={INPUT} />
          </label>
          <label className={LABEL}>
            Why this tax, or why none
            <input name="taxReason" maxLength={500} className={INPUT} />
            <span className={HINT}>Needed when there is no tax. The approver sees it.</span>
          </label>
        </>
      ) : null}
      <label className={LABEL}>
        The invoice
        <input
          type="file"
          name="file"
          accept={DOCUMENT_ACCEPT}
          onChange={(e) => setHasFile(Boolean(e.target.files?.length))}
          className="min-h-11 text-sm"
        />
        <span className={HINT}>{DOCUMENT_TYPE_HINT}</span>
      </label>
      {mayClaim ? (
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
          <input
            type="checkbox"
            checked={claimed}
            onChange={(e) => setClaim(e.target.checked)}
            className="size-5"
            data-kept
          />
          We can claim this VAT (used for taxable sales, with a valid VAT invoice)
        </label>
      ) : null}
      <label className={LABEL}>
        Note (optional)
        <input name="description" maxLength={200} className={INPUT} />
      </label>
      <Button type="submit" disabled={busy}>
        {busy ? "Saving…" : "Save the bill"}
      </Button>
      <FormAlert message={error} />
    </form>
  );
}

export function BillVatForm({ billId, claimable }: { billId: string; claimable: boolean }) {
  const [state, action] = useActionState(billVatAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-2">
      <input type="hidden" name="billId" value={billId} />
      <input type="hidden" name="claimable" value={claimable ? "no" : "yes"} />
      <SubmitButton pendingLabel="Saving…" variant="outline">
        {claimable ? "Mark: we can't claim this VAT" : "Mark: we can claim this VAT"}
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function CancelBillForm({ billId, stop }: { billId: string; stop?: boolean }) {
  const [state, action] = useActionState(cancelBillAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <input type="hidden" name="billId" value={billId} />
      <label className={LABEL}>
        {stop ? "Why it is stopped" : "Why it is cancelled"}
        <input name="reason" required maxLength={500} className={INPUT} />
      </label>
      <SubmitButton pendingLabel="Cancelling…" variant="outline">
        {stop ? "Stop paying this bill" : "Cancel this bill"}
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function BillFileButton({ billId }: { billId: string }) {
  const [error, setError] = useState("");
  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        className="w-fit"
        onClick={async () => {
          const opened = await billFileAction({ billId });
          if (opened.ok) window.location.assign(opened.url);
          else setError(opened.message);
        }}
      >
        Download the invoice
      </Button>
      <FormAlert message={error} />
    </div>
  );
}
