import { serveLetter } from "@/server/people/letter-file-route";

/** A letter's PDF for an owner, a super admin or HR (slice 2.2a). Each opening is in the change history. */
export async function GET(
  request: Request,
  { params }: RouteContext<"/app/people/letters/[id]/file">,
) {
  return serveLetter(request, (await params).id, false);
}
