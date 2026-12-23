import "server-only";

import { emailWorkerNotice } from "@/server/workforce/notify";

import type { PersonNotice } from "./staff-documents";

/**
 * The emails after a request for a document or an upload that wasn't accepted (slice 2.1). The database
 * already added the inbox items. An email says something is waiting in the app; it never names the
 * document, the type or the reason, and carries no file. Within the shared caps for emails to workers.
 */
const WORDS = {
  request: {
    kind: "document_request",
    title: "Your company asks for a document",
    body: "Open My documents in the app to see what is asked for and send it.",
  },
  rejected: {
    kind: "document_rejected",
    title: "A document wasn't accepted",
    body: "Open My documents in the app to see why, then send it again.",
  },
} as const;

export async function emailDocumentNotices(
  notices: readonly PersonNotice[],
  which: keyof typeof WORDS,
): Promise<void> {
  for (const n of notices) {
    try {
      await emailWorkerNotice(
        { organisationId: n.organisationId, workerId: n.workerId },
        n.itemId,
        { ...WORDS[which], link: "/m/me/documents" },
      );
    } catch (error) {
      console.error(
        "staff_documents.email_failed:",
        error instanceof Error ? error.name : "unknown",
      );
    }
  }
}
