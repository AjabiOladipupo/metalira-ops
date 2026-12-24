import { serveOfferCopy } from "@/server/people/offer-file-routes";

export async function POST(
  request: Request,
  { params }: RouteContext<"/app/people/letters/offers/[id]/copy">,
) {
  return serveOfferCopy(request, (await params).id);
}
