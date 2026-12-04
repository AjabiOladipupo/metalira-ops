"use server";

import type { CompanyFormState } from "@/server/identity/company-form-state";

/**
 * Slice L2.16: Lira's renewal reminder card (`credentials.remind`, src/server/lira/
 * certificate-cards.ts) runs the Certificates list's own spec (`remindCertificatesSpec`) through
 * cards.ts, as the person, after they have seen the card and only while the certificates it
 * pinned are unchanged. Called directly this refuses and changes nothing; it exists so the
 * capability registry names an action. The screens remind with `certificates.remind`.
 */
export async function liraRemindCertificatesAction(): Promise<CompanyFormState> {
  return {
    ok: false,
    status: 403,
    formError: "Ask Lira to remind them, or use Remind to renew on People > Certificates.",
  };
}
