"use client";

import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import type { PiiField } from "@/lib/mask";
import { revealWorkerPii } from "@/server/people/actions";
import { revealBankChangeAccount } from "@/server/people/bank-change-actions";
import { revealCertificateNumber } from "@/server/people/certificate-actions";

import { usePanelOpen } from "./panel-open";

const FIELD_NAMES: Record<PiiField, string> = {
  nin: "NIN",
  bank_account: "account number",
  rsa_pin: "RSA PIN",
  certificate_number: "certificate number",
};

/**
 * A masked personal data value with a Show button for roles allowed to see it in full. The full
 * value is fetched only on request, from the server, which checks the role and writes the
 * reveal to the audit log; it is kept in memory only while shown, and let go when its tab closes or the page is
 * left, so seeing it again asks the server, and is logged, again. With `bankChangeId`, the value
 * is the new account number of that bank-detail change instead of the worker's own.
 */
export function RevealValue({
  workerId,
  field,
  masked,
  canReveal,
  testId,
  bankChangeId,
  certificateId,
}: {
  workerId: string;
  field: PiiField;
  masked: string;
  canReveal: boolean;
  testId?: string;
  bankChangeId?: string;
  /** Slice L2.16: the value is this certificate's number instead of the worker's own field. */
  certificateId?: string;
}) {
  const [value, setValue] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // A closed tab stays on the page (slice 13.5); an answer that arrives after it closed goes too.
  const open = usePanelOpen();
  if (!open && value !== null) setValue(null);
  // Leaving the page hides it rather than ending it (Next keeps it for Back), which runs this.
  useEffect(() => () => setValue(null), []);

  function show() {
    setMessage(null);
    startTransition(async () => {
      const result = certificateId
        ? await revealCertificateNumber({ certificateId })
        : bankChangeId
          ? await revealBankChangeAccount({ changeId: bankChangeId })
          : await revealWorkerPii({ workerId, field });
      if (result.ok) {
        if (result.value === null) setMessage("Nothing on file.");
        else setValue(result.value);
      } else {
        setMessage(result.message);
      }
    });
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="font-mono tabular-nums" data-testid={testId}>
        {value ?? masked}
      </span>
      {canReveal ? (
        value === null ? (
          <Button
            variant="link"
            size="sm"
            onClick={show}
            disabled={pending}
            aria-label={`Show ${FIELD_NAMES[field]}`}
          >
            <Eye strokeWidth={1.75} aria-hidden />
            {pending ? "Showing…" : "Show"}
          </Button>
        ) : (
          <Button
            variant="link"
            size="sm"
            onClick={() => setValue(null)}
            aria-label={`Hide ${FIELD_NAMES[field]}`}
          >
            <EyeOff strokeWidth={1.75} aria-hidden />
            Hide
          </Button>
        )
      ) : null}
      {message ? (
        <span role="status" className="text-xs text-fg-muted">
          {message}
        </span>
      ) : null}
    </span>
  );
}
