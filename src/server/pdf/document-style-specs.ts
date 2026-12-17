import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { lagosToday } from "@/lib/dates";
import {
  DOCUMENT_STYLES,
  documentStyleProblems,
  isHexColour,
  normaliseHex,
  type DocumentStyle,
} from "@/lib/pdf-theme";
import type { Role } from "@/lib/roles";
import { renderInvoicePdf } from "@/server/business/invoicing/invoice-pdf";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { renderPayslipPdf } from "@/server/payroll/payslip-pdf";
import { takeReportDownload } from "@/server/reports/limit";

import { loadLogoPng } from "./logo";
import { sampleInvoice, samplePayslip } from "./samples";

/**
 * Slice PDF.1 (owner, 17 Dec 2026): Settings > Documents and PDFs.
 *
 * - `setDocumentStyleSpec`: owners and super admins save the company's style and three colours
 *   (`set_company_document_style`, which checks the roles, the area and the colours again and adds
 *   an insert-only version). Never a Lira card (`settings.document_style`, agent false).
 * - `documentSamplePdfSpec`: a sample invoice or payslip in the chosen style and colours, made on
 *   request and streamed (never stored), for everyone who opens the page. Counted against the
 *   person's report download limit (5 a minute, 30 an hour).
 */

/** Who changes the style (owner, 17 Dec 2026). */
export const DOCUMENT_STYLE_EDITORS = ["owner", "super_admin"] as const satisfies readonly Role[];

/** Who opens Settings > Documents and PDFs (read-only unless an editor): roles that see PDFs. */
export const DOCUMENT_STYLE_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
  "hr",
] as const satisfies readonly Role[];

const hex = z
  .string()
  .trim()
  .refine(isHexColour, { message: "Use a colour like #6D4CFF." })
  .transform(normaliseHex);

export const documentStyleSchema = z
  .object({
    style: z.enum(DOCUMENT_STYLES, { message: "Choose Classic, Bold header or Modern minimal." }),
    main: hex,
    accent: hex,
    soft: hex,
  })
  .superRefine((value, ctx) => {
    for (const p of documentStyleProblems(value)) {
      ctx.addIssue({ code: "custom", path: [p.colour], message: p.message });
    }
  });

function fromDbError(error: PostgrestError): never {
  switch (error.code) {
    case "42501":
    case "MLDS0":
    case "MLDS1":
    case "MLAR1":
      throw new MutationError(
        "forbidden",
        "Only an owner or a super admin can change how the company's PDFs look.",
      );
    case "MLDS2":
      throw new MutationError("invalid", error.message, { style: error.message });
    case "MLDS3":
    case "MLDS4":
      throw new MutationError("invalid", error.message, { main: error.message });
    case "MLDS5":
      throw new MutationError("invalid", error.message, { accent: error.message });
    case "MLDS6":
      throw new MutationError("invalid", error.message, { soft: error.message });
    default:
      throw new Error(`PDF style change failed (${error.code})`);
  }
}

export const setDocumentStyleSpec: MutationSpec<
  typeof documentStyleSchema,
  DocumentStyle & { unchanged: boolean }
> = {
  area: "settings",
  schema: documentStyleSchema,
  roles: DOCUMENT_STYLE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_company_document_style", {
      p_organisation_id: organisationId,
      p_style: data.style,
      p_main: data.main,
      p_accent: data.accent,
      p_soft: data.soft,
    });
    if (error) fromDbError(error);
    const unchanged = Boolean((saved as { unchanged?: unknown } | null)?.unchanged);
    return { ...data, unchanged };
  },
};

export const documentSampleSchema = z.object({
  doc: z.enum(["invoice", "payslip"]),
  style: z.enum(DOCUMENT_STYLES),
  main: hex,
  accent: hex,
  soft: hex,
});

export interface DocumentSample {
  bytes: Uint8Array;
  fileName: string;
}

export const documentSamplePdfSpec: MutationSpec<typeof documentSampleSchema, DocumentSample> = {
  area: "settings",
  schema: documentSampleSchema,
  roles: DOCUMENT_STYLE_READERS,
  run: async ({ supabase, organisationId, data }) => {
    if (documentStyleProblems(data).length > 0) {
      throw new MutationError("invalid", "Pick colours that read before making a sample.");
    }
    await takeReportDownload(supabase, organisationId);
    const { data: org, error } = await supabase
      .from("organisations")
      .select("name, legal_name, logo_path")
      .eq("id", organisationId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the company (${error.code})`);
    const name = org?.legal_name || org?.name || "Your company";
    const logoPng = await loadLogoPng(supabase, org?.logo_path ?? null);
    const documentStyle: DocumentStyle = {
      style: data.style,
      main: data.main,
      accent: data.accent,
      soft: data.soft,
    };
    const madeOn = lagosToday();
    const bytes =
      data.doc === "invoice"
        ? await renderInvoicePdf(sampleInvoice(name), { logoPng, madeOn, documentStyle })
        : await renderPayslipPdf(samplePayslip(org?.name || name), {
            logoPng,
            madeOn,
            documentStyle,
          });
    return { bytes, fileName: `sample-${data.doc}-${data.style}.pdf` };
  },
};
