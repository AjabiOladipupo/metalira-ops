import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { downloadMyMessages } from "@/server/chat/my-messages";

/** Slice 14.6: one's own chat messages, to keep. */
export function GET() {
  return downloadMyMessages(WORKER_SIGN_IN_PATH);
}
