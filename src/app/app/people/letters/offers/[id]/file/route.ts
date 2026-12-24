import { serveOffer } from "@/server/people/offer-file-routes";

export async function GET(
  request: Request,
  { params }: RouteContext<"/app/people/letters/offers/[id]/file">,
) {
  return serveOffer(request, (await params).id);
}
