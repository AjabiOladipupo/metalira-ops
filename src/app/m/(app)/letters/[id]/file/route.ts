import { serveLetter } from "@/server/people/letter-file-route";

/** The signed-in person's own letter as a PDF (slice 2.2a). */
export async function GET(request: Request, { params }: RouteContext<"/m/letters/[id]/file">) {
  return serveLetter(request, (await params).id, true);
}
