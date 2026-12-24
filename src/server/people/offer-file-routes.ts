import "server-only";

import { z } from "zod";

import { isCrossSiteRequest } from "@/lib/cross-site";
import { formatDateTime } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { refusalText } from "@/lib/refusals";
import { createServerSupabase } from "@/lib/supabase/server";
import { CSV_BOM, csvLine } from "@/server/data-export/csv";
import { ZipStreamWriter } from "@/server/data-export/zip-stream";
import { MutationError, mutate } from "@/server/identity/mutate";
import { getSession } from "@/server/identity/session";

import { readLetterPdf } from "./letter-files";
import { ensureOfferPdf } from "./offer-files";
import { copyOfferSpec, type HeldAboutAddress } from "./offers";

const PRIVATE = {
  "cache-control": "private, no-store, max-age=0",
  pragma: "no-cache",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; sandbox",
} as const;

const plain = (message: string, status: number) =>
  new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...PRIVATE },
  });
const file = (bytes: Uint8Array, type: string, name: string) =>
  new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
    status: 200,
    headers: {
      "content-type": type,
      "content-length": String(bytes.length),
      "content-disposition": `attachment; filename="${name}"`,
      ...PRIVATE,
    },
  });

/** An offer's PDF for a manager (slice 2.2b): the database checks, counts and logs it first. */
export async function serveOffer(request: Request, id: string): Promise<Response> {
  if (isCrossSiteRequest(request)) return plain("Open the offer from Metalira.", 403);
  if (!z.uuid().safeParse(id).success) return plain("You can't open that offer.", 404);
  const which = new URL(request.url).searchParams.get("copy") === "signed" ? "signed" : "sent";
  try {
    const session = await getSession();
    if (!session) return plain("Sign in to open the offer.", 401);
    if (!session.active) return plain("You can't open that offer.", 403);
    const { organisationId } = session.active;
    const { error } = await (
      await createServerSupabase()
    ).rpc("open_offer_file", {
      p_organisation_id: organisationId,
      p_offer_id: id,
      p_which: which,
    });
    if (error?.code === "MLJF9") return plain(error.message, 429);
    if (error) return plain(refusalText(error.code) ?? "You can't open that offer.", 403);
    const recorded = await ensureOfferPdf(organisationId, id, which);
    return file(
      await readLetterPdf(organisationId, id, which, recorded),
      "application/pdf",
      "letter.pdf",
    );
  } catch (error) {
    console.error("offers.manager_file_failed:", errorSummary(error));
    return plain("The offer couldn't be read. Try again in a minute.", 502);
  }
}

const HEAD = [
  "letter",
  "first_name",
  "last_name",
  "job_title",
  "start_date",
  "sent_at",
  "sent_by",
  "status",
  "answered_at",
  "name_they_typed",
  "their_reason",
  "company_reason",
  "closed_at",
  "closed_note",
  "text",
];

/** What a company holds about an address it sent offers to, as a ZIP for the person (slice 2.2b). Pure but for the PDFs. */
export async function heldAboutAddressZip(
  held: HeldAboutAddress,
  pdf: (offerId: string, which: "sent" | "signed") => Promise<Uint8Array>,
  now = new Date(),
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const zip = new ZipStreamWriter((c) => void chunks.push(c), now);
  await zip.addEntry(
    "README.txt",
    [
      [
        `${held.company_name}: what it holds about ${held.email}`,
        "",
        `Made ${formatDateTime(now.toISOString())}, Lagos time, in Metalira Ops.`,
        "- job-offers.csv: every job offer sent to this address, what it says and what was answered.",
        "- links.csv: each link sent, when it was opened, and how many wrong addresses were typed.",
        "- letters/: each offer's PDF, and the accepted copy if there is one.",
        ...(held.by_mistake.length > 0
          ? [
              "- sent-by-mistake.csv: offers sent to this address that were meant for somebody else: when, and what was",
              "  answered from here. What they said isn't included, because it is about that person.",
            ]
          : []),
        "",
        "It covers job offers. If this person also worked here, their record has a copy of its own.",
        "",
      ].join("\r\n"),
    ],
    { compress: true },
  );
  await zip.addEntry(
    "job-offers.csv",
    [
      CSV_BOM,
      csvLine(HEAD),
      ...held.offers.map((o) =>
        csvLine([
          o.letter,
          o.first_name,
          o.last_name,
          o.job_title,
          o.start_date,
          o.sent_at,
          o.sent_by,
          o.status,
          o.answered_at,
          o.typed_name,
          o.their_reason,
          o.company_reason,
          o.closed_at,
          o.closed_note,
          o.text,
        ]),
      ),
    ],
    { compress: true },
  );
  await zip.addEntry(
    "links.csv",
    [
      CSV_BOM,
      csvLine(["letter", "sent_at", "works_until", "opened_at", "wrong_addresses"]),
      ...held.offers.flatMap((o) =>
        o.links.map((l) =>
          csvLine([o.letter, l.sent_at, l.expires_at, l.opened_at, l.wrong_addresses]),
        ),
      ),
    ],
    { compress: true },
  );
  if (held.by_mistake.length > 0) {
    await zip.addEntry(
      "sent-by-mistake.csv",
      [
        CSV_BOM,
        csvLine(["sent_at", "found_at", "answer", "answered_at", "their_reason"]),
        ...held.by_mistake.map((o) =>
          csvLine([o.sent_at, o.found_at, o.answer, o.answered_at, o.their_reason]),
        ),
      ],
      { compress: true },
    );
  }
  for (const [i, o] of held.offers.entries()) {
    if (o.has_sent_pdf) {
      await zip.addEntry(`letters/${i + 1}-as-sent.pdf`, [await pdf(o.id, "sent")], {
        compress: false,
      });
    }
    if (o.has_accepted_pdf) {
      await zip.addEntry(`letters/${i + 1}-accepted.pdf`, [await pdf(o.id, "signed")], {
        compress: false,
      });
    }
  }
  await zip.finish();
  return Buffer.concat(chunks);
}

/** "Copy of what we hold", after the manager ticked that they checked who is asking. */
export async function serveOfferCopy(request: Request, id: string): Promise<Response> {
  if (isCrossSiteRequest(request)) return plain("Make the copy from Metalira.", 403);
  const form = await request.formData().catch(() => null);
  try {
    const { organisationId, held } = await mutate(copyOfferSpec, {
      offerId: id,
      checked: (form?.get("checked") === "yes") as true,
    });
    const zip = await heldAboutAddressZip(held, async (offerId, which) =>
      readLetterPdf(
        organisationId,
        offerId,
        which,
        await ensureOfferPdf(organisationId, offerId, which),
      ),
    );
    return file(zip, "application/zip", "job-offers-copy.zip");
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      const message = Object.values(error.fieldErrors).find(Boolean) ?? error.message;
      return plain(message, error.code === "unauthenticated" ? 401 : 403);
    }
    console.error("offers.copy_failed:", errorSummary(error));
    return plain("The copy couldn't be made. Try again in a minute.", 502);
  }
}
