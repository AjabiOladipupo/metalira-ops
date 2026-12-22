import { isCrossSiteRequest } from "@/lib/cross-site";
import { NO_PICTURE_NAMED } from "@/lib/id-cards";
import { refusalText } from "@/lib/refusals";
import { MutationError, mutate } from "@/server/identity/mutate";
import { printIdCardsSpec } from "@/server/people/id-card-print";

/** A full file is 90 pictures and 180 pages. */
export const maxDuration = 120;

/**
 * One PDF of ID cards to print (slice ID.2, docs/ID_CARDS.md "Printing"), from the print page or
 * one person's page: `{ cardIds, layout }` as JSON, from this site only. `mutate()` checks the
 * person makes cards, builds the file and records which cards, never a name or a code. Nothing is
 * stored and nothing is logged. A full file is about 9 MB, more than the host sends in one piece
 * (4.5 MB), so it is streamed.
 */
function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" },
  });
}

const PIECE = 256 * 1024;

function pieces(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(sent, sent + PIECE));
      sent += PIECE;
    },
  });
}

export async function POST(request: Request) {
  if (isCrossSiteRequest(request)) return plain("Print from People > ID cards.", 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return plain("Print from People > ID cards.", 415);
  }
  const body: unknown = await request.json().catch(() => null);
  let file;
  try {
    file = await mutate(printIdCardsSpec, body as never);
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") return plain("Sign in to print cards.", 401);
      if (error.code === "forbidden") return plain(error.message, 403);
      if (error.code === "invalid") {
        return plain(Object.values(error.fieldErrors)[0] ?? error.message, 400);
      }
      const code = (error.cause as { cause?: { code?: string } } | undefined)?.cause?.code;
      const why = code ? refusalText(code) : null;
      if (why) return plain(why, 400);
    }
    console.error("id_cards.print_failed:", error instanceof Error ? error.name : "unknown error");
    return plain("The file couldn't be made. Try again in a minute.", 500);
  }
  return new Response(pieces(file.bytes), {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="id-cards-${file.layout === "a4" ? "a4-sheets" : "card-size"}.pdf"`,
      "cache-control": "private, no-store, max-age=0",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-cards-printed": String(file.printed.length),
      "x-cards-left": String(file.left),
      // Staff IDs may hold any letter, so the list is encoded; a header has little room, so only the
      // first are named.
      "x-cards-no-picture": encodeURIComponent(
        JSON.stringify(file.noPicture.slice(0, NO_PICTURE_NAMED)),
      ),
      "x-cards-no-picture-more": String(Math.max(0, file.noPicture.length - NO_PICTURE_NAMED)),
    },
  });
}
