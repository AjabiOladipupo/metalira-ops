import { EQUIPMENT_COLUMNS } from "@/lib/equipment";
import { canAccessHref } from "@/lib/nav";
import { getSession } from "@/server/identity/session";
import { csvResponse } from "@/server/people/imports/route-access";

/** The import's column names, and three rows to write over. Nothing of the company's is in it. */
export async function GET() {
  const session = await getSession();
  if (!session) return new Response("Sign in to download this file.", { status: 401 });
  if (!session.active || !canAccessHref(session.active.access, "/app/people/equipment/import")) {
    return new Response("Your role can't download this file.", { status: 403 });
  }
  const rows = [
    EQUIPMENT_COLUMNS.map((c) => c.header),
    ["Laptop", "LT-001", "HP 250", "Good", "EMP-0001", "", "05/01/2026", "", ""],
    ["Key", "K-07", "Till key", "Good", "", "Head office", "", "", ""],
    ["Uniform", "", "Polo shirt", "New", "EMP-0001", "", "05/01/2026", "2", ""],
  ];
  return csvResponse(
    `\uFEFF${rows.map((r) => r.join(",")).join("\r\n")}\r\n`,
    "equipment_import_template.csv",
  );
}
