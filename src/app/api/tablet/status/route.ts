import { tabletStatus } from "@/server/tablet/status-handler";

/** Whether this tablet may still be used (slice 3.4). */
export async function GET(request: Request) {
  return tabletStatus(request);
}
