import "server-only";

import { formatDate, formatDateTime } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { exportCell } from "@/server/exports/csv";

import { chatContext } from "./context";

const PAGE = 1000;
/** 200,000 messages: far above 12 months at the daily limit anyone reaches. */
const MOST_PAGES = 200;

/**
 * Slice 14.6: the messages the signed-in person wrote, as a CSV they keep (`GET <chat page>/my-messages`).
 * Theirs alone: the copy of a person's data that HR or an owner makes leaves chat out, because they
 * must never read it. It names no one else. Written as it is read, so it is never all in memory.
 */
export async function downloadMyMessages(signIn: string): Promise<Response> {
  const me = await chatContext();
  if (!me) return new Response(null, { status: 303, headers: { location: signIn } });
  const line = (cells: string[]) => `${cells.map(exportCell).join(",")}\r\n`;
  const encoder = new TextEncoder();
  let after: { at: string; id: string } | undefined;
  let pages = 0;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      // So Excel reads it as UTF-8.
      controller.enqueue(
        encoder.encode(`\uFEFF${line(["Sent", "Chat", "Your message", "File", "Note"])}`),
      );
    },
    async pull(controller) {
      const { data, error } = await me.supabase.rpc("chat_my_messages", {
        p_organisation_id: me.organisationId,
        p_after_at: after?.at,
        p_after_id: after?.id,
        p_limit: PAGE,
      });
      if (error) {
        console.error("chat.my_messages_failed:", errorSummary(new Error(error.code)));
        // A broken download, never a short one that looks whole.
        return controller.error(new Error("Could not read the messages"));
      }
      const text = data
        .map((m) =>
          line([
            formatDateTime(m.created_at),
            m.chat,
            m.body ?? "",
            m.file ?? "",
            m.removed_at
              ? `Removed by ${m.by_company ? "your company" : "you"} on ${formatDate(m.removed_at)}`
              : m.edited_at
                ? "Edited"
                : "",
          ]),
        )
        .join("");
      if (text) controller.enqueue(encoder.encode(text));
      const last = data.at(-1);
      pages += 1;
      if (!last || data.length < PAGE || pages >= MOST_PAGES) return controller.close();
      after = { at: last.created_at, id: last.id };
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="my-chat-messages.csv"',
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
