import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadDocumentStyle, styleOnly } from "@/server/pdf/document-style";
import { DOCUMENT_STYLE_EDITORS } from "@/server/pdf/document-style-specs";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import { DocumentStyleForm, DocumentStyleView } from "./_components/document-style-form";

export const metadata: Metadata = { title: "Documents and PDFs" };

/**
 * Settings > Documents and PDFs (slice PDF.1, owner 17 Dec 2026): the company's PDF style
 * (Classic, Bold header, Modern minimal) and three colours (Main, Accent, Soft) for its invoices,
 * credit notes, receipts, payslips and service reports. Owners and super admins change it; admins,
 * Finance and HR see it read-only. Metalira's own subscription invoice keeps the Metalira look.
 */
async function DocumentSettings() {
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const [current, company] = await Promise.all([
    loadDocumentStyle(supabase, organisationId),
    supabase.from("organisations").select("name").eq("id", organisationId).maybeSingle(),
  ]);
  const companyName = company.data?.name ?? "Your company";
  const canEdit = hasAnyPack(access, DOCUMENT_STYLE_EDITORS);
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Documents and PDFs"
        description={
          billingOff(access)
            ? "One style and three colours for your payslips and other PDFs."
            : "One style and three colours for your invoices, credit notes, receipts, payslips and service reports."
        }
      />
      {canEdit ? (
        <DocumentStyleForm initial={styleOnly(current)} companyName={companyName} />
      ) : (
        <DocumentStyleView current={styleOnly(current)} companyName={companyName} />
      )}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/documents">
      <DocumentSettings />
    </RouteGate>
  );
}
