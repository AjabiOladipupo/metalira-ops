import { serveStaffDocument } from "@/server/people/staff-document-file";

/** The signed-in person's own document, from a 60-second link (slice 2.1). Linked managers use it too. */
export async function GET(request: Request) {
  return serveStaffDocument(request, true);
}
