import { tabletPunch } from "@/server/tablet/punch-handler";

/** One queued clock-in or clock-out from a shared tablet (slice 3.4). */
export async function POST(request: Request) {
  return tabletPunch(request);
}
