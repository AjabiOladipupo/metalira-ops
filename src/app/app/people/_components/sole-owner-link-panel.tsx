import {
  soleOwnerLinkBlocker,
  soleOwnerRecordLabel,
  soleOwnerSecondPersonWarning,
  type SoleOwnerLinkOption,
} from "@/lib/sole-owner-link";

import { SoleOwnerLinkForm } from "./clock-link-forms";

/**
 * Slice MC.3: what the company's only owner sees about linking their own record, on My time and
 * on their own employee page: the one-step form when the database says it is open, otherwise why
 * not. Nothing for other owners' companies (`other_owners`) or a login already linked.
 */
export function SoleOwnerLinkPanel({ option }: { option: SoleOwnerLinkOption }) {
  if (option.state === "available" && option.workerId) {
    return (
      <SoleOwnerLinkForm
        workerId={option.workerId}
        recordLabel={soleOwnerRecordLabel(option)}
        warning={soleOwnerSecondPersonWarning(option)}
      />
    );
  }
  const blocker = soleOwnerLinkBlocker(option);
  if (!blocker) return null;
  return (
    <p className="m-0 text-sm" data-testid="sole-owner-link-blocked" data-state={option.state}>
      {blocker}
    </p>
  );
}
