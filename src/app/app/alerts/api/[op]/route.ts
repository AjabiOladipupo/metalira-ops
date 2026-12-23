import { handleAlertsRequest } from "@/server/alerts/http";

/** Slice 14.5: a person's own phone alerts (src/server/alerts/http.ts). */
export async function POST(request: Request, { params }: { params: Promise<{ op: string }> }) {
  return handleAlertsRequest(request, (await params).op, "app");
}
