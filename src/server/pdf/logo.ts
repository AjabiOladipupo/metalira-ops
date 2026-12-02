import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { ORG_ASSETS_BUCKET } from "@/server/identity/company";
import type { Database } from "@/types/db";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Whether a stored logo path is a PNG, the only kind a PDF prints (an SVG is left out). */
export function logoPrintsOnPdf(logoPath: string | null | undefined): boolean {
  return Boolean(logoPath?.toLowerCase().endsWith(".png"));
}

/**
 * The company's logo as PNG bytes for a PDF (payslips, invoices), or null: no logo, an SVG logo,
 * bytes that aren't a PNG, or Storage failing. `admin` is the secret-key client (server only).
 */
export async function loadLogoPng(
  admin: SupabaseClient<Database>,
  logoPath: string | null,
): Promise<Uint8Array | null> {
  if (!logoPath || !logoPrintsOnPdf(logoPath)) return null;
  try {
    const { data, error } = await admin.storage.from(ORG_ASSETS_BUCKET).download(logoPath);
    if (error || !data) return null;
    const bytes = new Uint8Array(await data.arrayBuffer());
    return PNG.every((b, i) => bytes[i] === b) ? bytes : null;
  } catch {
    return null;
  }
}
