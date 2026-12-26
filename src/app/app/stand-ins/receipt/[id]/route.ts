import { openStandInReceipt } from "@/server/people/stand-in-receipt-route";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return openStandInReceipt((await params).id, new URL(request.url).searchParams.get("as"));
}
