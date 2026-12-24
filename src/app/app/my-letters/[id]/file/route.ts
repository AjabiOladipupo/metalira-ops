import { serveLetter } from "@/server/people/letter-file-route";

/** A linked manager's own letter as a PDF (slice 2.2a). */
export async function GET(request: Request, { params }: RouteContext<"/app/my-letters/[id]/file">) {
  return serveLetter(request, (await params).id, true);
}
