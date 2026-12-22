import { handleChatRequest } from "@/server/chat/http";

/** Slice 14.1: the chat screen's reads and changes (src/server/chat/http.ts). */
export async function POST(request: Request, { params }: { params: Promise<{ op: string }> }) {
  return handleChatRequest(request, (await params).op);
}
