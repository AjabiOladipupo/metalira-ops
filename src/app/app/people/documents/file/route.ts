import { serveStaffDocument } from "@/server/people/staff-document-file";

/** A staff document, from the 60-second link its "Open" button makes (slice 2.1). */
export async function GET(request: Request) {
  return serveStaffDocument(request, false);
}
