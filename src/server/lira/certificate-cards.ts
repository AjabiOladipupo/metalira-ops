import "server-only";

import { z } from "zod";

import { lagosToday } from "@/lib/dates";
import { nameKey } from "@/server/capabilities/ops-card-data";
import { remindCertificatesPin } from "@/server/capabilities/certificate-previews";
import { emailCertificateReminders } from "@/server/people/certificate-notices";
import {
  remindCertificatesSpec,
  remindMessage,
  type RemindResult,
} from "@/server/people/certificates";

import type { CardConfig } from "./cards";
import { text } from "./onboarding-cards";
import { selectExpiring } from "./reads/certificates";

/**
 * Slice L2.16 (docs/LIRA.md "What L2.16 built"): "remind everyone whose guard licence expires
 * this month" as one card. It runs the Certificates list's own `mutate()` spec
 * (`remindCertificatesSpec`) as the person through cards.ts, so roles (owner, super admin, admin,
 * HR, ops manager), the People area, Zod, the database's once-in-7-days rule and the `lira` audit
 * channel all apply. The capability's own action refuses (src/server/lira/certificate-actions.ts):
 * only the card writes.
 *
 * - The model names the window, the type and, optionally, the people, as the person did; the
 *   prepare step finds the certificates as the person. Ids never come from the model.
 * - Only expired or expiring certificates (inside their warning window) are reminded; anyone
 *   reminded in the last 7 days is left off the card and counted.
 * - At most 30 on one card; more asks the person to narrow the window or the type.
 * - The card pins each certificate's status, expiry and last reminder: Confirm refuses if any
 *   moved.
 * - The text is fixed (the database writes it); Lira never writes the message. The email goes
 *   after the change, as the screen's own button does.
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];

const MAX_ON_CARD = 30;
const WEEK_MS = 7 * 86_400_000;

const REMIND_INPUT = z.object({
  window: z
    .string()
    .optional()
    .describe('When: "this month" (default), "next month", "30 days" or "expired".'),
  type: z
    .string()
    .optional()
    .describe("One certificate or licence type, by name. Default: every type."),
  names: z
    .string()
    .optional()
    .describe("Only these people, by full name, comma separated. Default: everyone due."),
});

async function prepareRemind(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const today = lagosToday();
  const selected = await selectExpiring(ctx.supabase, ctx.organisationId, today, {
    window: text(raw, "window") || undefined,
    type: text(raw, "type") || undefined,
  });
  if (typeof selected === "string") return selected;
  let rows = selected.rows.filter((r) => r.state === "expired" || r.state === "expiring");

  const names = text(raw, "names", 2000)
    .split(/\s*(?:,|;|\band\b|&)\s*/i)
    .map((n) => n.trim())
    .filter(Boolean);
  if (names.length > 0) {
    const picked: typeof rows = [];
    for (const name of names) {
      const matches = rows.filter((r) => nameKey(r.workerName) === nameKey(name));
      const people = new Set(matches.map((r) => r.workerId));
      if (people.size === 0) {
        return `${name} has no certificate expiring ${selected.label}.`;
      }
      if (people.size > 1) {
        return `More than one person called ${name} has a certificate due. Remind them from People > Certificates.`;
      }
      picked.push(...matches.filter((m) => !picked.some((p) => p.id === m.id)));
    }
    rows = picked;
  }

  const now = Date.now();
  const recent = rows.filter(
    (r) => r.lastRemindedAt !== null && now - Date.parse(r.lastRemindedAt) < WEEK_MS,
  );
  rows = rows.filter((r) => !recent.includes(r));
  if (rows.length === 0) {
    return recent.length > 0
      ? `Everyone due ${selected.label} was reminded in the last 7 days (${recent.length}).`
      : `No certificate is expired or in its warning window ${selected.label}.`;
  }
  if (rows.length > MAX_ON_CARD) {
    return `${rows.length} certificates are due ${selected.label}. Lira reminds at most ${MAX_ON_CARD} at a time: name a type or a shorter window.`;
  }
  return { certificateIds: rows.map((r) => r.id).join(",") };
}

export const CERTIFICATE_CARDS: Readonly<Record<string, CardConfig>> = {
  "credentials.remind": {
    spec: remindCertificatesSpec,
    title: "Remind to renew",
    toolInput: REMIND_INPUT,
    // The words the person used, as rows of their own; the preview lists each certificate.
    fields: { window: "When", type: "Type", names: "Only" },
    refuse: {
      certificateIds: "Name the window, the type or the people; Lira finds the certificates.",
    },
    prepare: prepareRemind,
    pin: remindCertificatesPin,
    pinMessage:
      "A certificate on this card was renewed, removed or reminded since the card was made. Ask Lira again.",
    follow: async (result, session) => {
      const sent = await emailCertificateReminders(session.organisationId, result as RemindResult);
      return sent > 0 ? `Emailed ${sent}.` : null;
    },
    done: (result) => ({
      message: `${remindMessage(result as RemindResult)}.`,
      link: { href: "/app/people/certificates", label: "Open certificates" },
    }),
    revalidate: [{ path: "/app/people/certificates" }, { path: "/app/people", type: "layout" }],
  },
};
