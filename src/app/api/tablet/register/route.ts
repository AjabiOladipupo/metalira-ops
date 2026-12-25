import { registerTablet } from "@/server/tablet/register-handler";

/** A tablet uses its one-time code (slice 3.4). */
export async function POST(request: Request) {
  return registerTablet(request);
}
