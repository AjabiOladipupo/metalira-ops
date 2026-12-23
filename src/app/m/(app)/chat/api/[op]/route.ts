import { handleChatRequest } from "@/server/chat/http";

/** A sent message's phone alerts go after the answer, in the same run (slice 14.5). */
export const maxDuration = 60;

/** Slice 14.1: the chat screen's reads and changes (src/server/chat/http.ts). */
export async function POST(request: Request, { params }: { params: Promise<{ op: string }> }) {
  return handleChatRequest(request, (await params).op);
}
