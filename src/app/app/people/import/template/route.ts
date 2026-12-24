import { createServerSupabase } from "@/lib/supabase/server";
import { importTemplateCsv } from "@/server/people/imports/downloads";
import { loadOwnFields } from "@/server/people/own-fields";
import { csvResponse, importRouteAccess } from "@/server/people/imports/route-access";

/** "Download template (.csv)": the 33 template columns and the company's own fields, ready to fill. */
export async function GET() {
  const access = await importRouteAccess();
  if (!access.ok) return access.response;
  const fields = await loadOwnFields(await createServerSupabase(), access.organisationId);
  return csvResponse(importTemplateCsv(fields.map((f) => f.name)), "employee_import_template.csv");
}
