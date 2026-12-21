import "server-only";

import { createHash } from "node:crypto";
import { createElement } from "react";
import { z } from "zod";

import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { LowStockEmail, lowStockSubject } from "@/server/email/templates/low-stock";
import { usersCoveredByDigest, type DigestCoverage } from "@/server/home/daily-digest";
import { recipientsSeeingArea } from "@/server/identity/area-members";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * The daily low-stock email (slice 7.2), from the daily cron route (/api/cron/query-reminders)
 * after the certificate digest. For each company with an active item at or below its reorder
 * level in an active store (public.low_stock_digest_rows, on the company's own date), one email to
 * each operations manager (every store) and each store's keeper (their stores), up to 10 people,
 * never someone whose custom role hides Stores. Counts and item names only. A manager who has the
 * morning email on (slice 11.14) and gets its low-stock row isn't emailed here: that email counts
 * the same items each morning (not in Simple mode, where Stores is hidden: the old email stays).
 *
 * Inside the shared caps: one public.claim_manager_email per company and day (kind
 * `low_stock_digest`), so a second run the same day sends nothing. Logs counts and error names
 * only.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

const MAX_RECIPIENTS = 10;
const MAX_COMPANIES = 200;
const MAX_ITEMS_A_STORE = 30;

export interface LowStockDigestResult {
  companies: number;
  emailed: number;
  skipped: number;
  failed: number;
}

/** A stable reference for one company's email on one day (a version-8 style UUID). */
export function lowStockRef(organisationId: string, today: string): string {
  const hex = createHash("sha256")
    .update(`low_stock_digest|${organisationId}|${today}`)
    .digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

interface Row {
  organisation_id: string;
  today: string;
  store_id: string;
  store_name: string;
  keeper_user_id: string | null;
  item_name: string;
}

/**
 * Who gets which stores: every operations manager all of them, a keeper their own. Keepers always
 * get theirs (review L4); the recipient and per-company caps apply to the operations managers only.
 */
async function recipients(
  admin: Admin,
  organisationId: string,
  rows: readonly Row[],
  coverage?: DigestCoverage,
): Promise<{ userId: string; to: string; storeIds: Set<string> | null; keeper: boolean }[]> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id")
    .eq("organisation_id", organisationId)
    .overlaps("packs", ["ops_manager"]);
  if (error) throw new Error(`Could not read managers (${error.code})`);
  const managers = new Set((data ?? []).map((m) => m.user_id));
  const keepers = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.keeper_user_id || managers.has(r.keeper_user_id)) continue;
    const set = keepers.get(r.keeper_user_id) ?? new Set<string>();
    set.add(r.store_id);
    keepers.set(r.keeper_user_id, set);
  }
  const visible = await recipientsSeeingArea(admin, organisationId, "stores", [
    ...managers,
    ...keepers.keys(),
  ]);
  const covered = await usersCoveredByDigest(
    organisationId,
    visible,
    "low_stock_digest",
    admin,
    coverage,
  );
  const out: { userId: string; to: string; storeIds: Set<string> | null; keeper: boolean }[] = [];
  let managersAdded = 0;
  // Keepers first, uncapped; then operations managers up to the cap.
  const ordered = [...visible].sort(
    (a, b) => Number(managers.has(a)) - Number(managers.has(b)) || a.localeCompare(b),
  );
  for (const userId of ordered) {
    if (covered.has(userId)) continue;
    const isManager = managers.has(userId);
    if (isManager && managersAdded >= MAX_RECIPIENTS) continue;
    const { data: user } = await admin.auth.admin.getUserById(userId);
    const to = user.user?.email;
    if (!to || !user.user?.email_confirmed_at || !z.email().safeParse(to).success) continue;
    if (out.some((o) => o.to.toLowerCase() === to.toLowerCase())) continue;
    out.push({
      userId,
      to,
      storeIds: isManager ? null : (keepers.get(userId) ?? null),
      keeper: !isManager,
    });
    if (isManager) managersAdded += 1;
  }
  return out;
}

function storesFor(rows: readonly Row[], storeIds: Set<string> | null) {
  const byStore = new Map<string, { name: string; items: string[] }>();
  for (const r of rows) {
    if (storeIds && !storeIds.has(r.store_id)) continue;
    const entry = byStore.get(r.store_id) ?? { name: r.store_name, items: [] };
    if (entry.items.length < MAX_ITEMS_A_STORE) entry.items.push(r.item_name);
    byStore.set(r.store_id, entry);
  }
  return [...byStore.values()];
}

export async function runLowStockDigest(
  options: { coverage?: DigestCoverage } = {},
): Promise<LowStockDigestResult> {
  const admin = createAdminSupabase({ channel: "system" });
  const result: LowStockDigestResult = { companies: 0, emailed: 0, skipped: 0, failed: 0 };
  const { data, error } = await admin.rpc("low_stock_digest_rows");
  if (error) throw new Error(`Could not read low stock (${error.code})`);
  const byOrg = new Map<string, Row[]>();
  for (const r of (data ?? []) as Row[]) {
    const list = byOrg.get(r.organisation_id) ?? [];
    list.push(r);
    byOrg.set(r.organisation_id, list);
  }
  const appUrl = emailAppUrl();

  for (const [organisationId, rows] of [...byOrg.entries()].slice(0, MAX_COMPANIES)) {
    result.companies += 1;
    try {
      const people = await recipients(admin, organisationId, rows, options.coverage);
      if (people.length === 0) {
        result.skipped += 1;
        continue;
      }
      const ref = lowStockRef(organisationId, rows[0]!.today);
      // The caps and the once-a-day claim cover the operations managers only; keepers always get
      // theirs, kept to once a day by the email's own idempotency key (review L4).
      const managerCount = people.filter((p) => !p.keeper).length;
      let managersClaimed = false;
      if (managerCount > 0) {
        const claim = await admin.rpc("claim_manager_email", {
          p_organisation_id: organisationId,
          p_kind: "low_stock_digest",
          p_ref_id: ref,
          p_recipients: managerCount,
          p_org_cap: INBOX_EMAIL_CAPS.perCompany,
          p_global_cap: INBOX_EMAIL_CAPS.overall,
        });
        if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
        managersClaimed = claim.data === true;
      }
      const sendTo = people.filter((p) => p.keeper || managersClaimed);
      if (sendTo.length === 0) {
        result.skipped += 1;
        continue;
      }
      const { data: org } = await admin
        .from("organisations")
        .select("name")
        .eq("id", organisationId)
        .maybeSingle();
      for (const person of sendTo) {
        const stores = storesFor(rows, person.storeIds);
        if (stores.length === 0) continue;
        try {
          await sendEmail({
            to: person.to,
            subject: lowStockSubject(stores.reduce((n, s) => n + s.items.length, 0)),
            react: createElement(LowStockEmail, {
              organisationName: emailDisplayName(org?.name ?? null),
              stores,
              storesUrl: `${appUrl}/app/stores`,
              appUrl,
            }),
            tags: [{ name: "type", value: "low_stock_digest" }],
            idempotencyKey: `low-stock/${ref}/${person.userId}`,
          });
          result.emailed += 1;
        } catch (sendError) {
          result.failed += 1;
          console.error(
            "stores.low_stock_email_failed:",
            sendError instanceof Error ? sendError.name : "unknown",
          );
        }
      }
    } catch (companyError) {
      result.failed += 1;
      console.error(
        "stores.low_stock_digest_failed:",
        companyError instanceof Error ? companyError.name : "unknown",
      );
    }
  }
  return result;
}
