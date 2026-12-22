import "server-only";

import { Suspense } from "react";

import { billingOff, hasAnyPack } from "@/lib/access";
import { ChainSteps } from "@/components/billing/chain-steps";
import { buildChain, CHAIN_HREFS, type ChainCounts, type ChainKey } from "@/lib/billing/chain";
import { defaultUpTo } from "@/lib/billing/unbilled";
import { canAccessHref } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { PAYMENT_EDITORS } from "@/server/business/collections/payments";
import { organisationToday } from "@/server/business/contracts-data";
import { INVOICE_READERS } from "@/server/business/invoicing/invoices";
import { loadUnbilledQueue, UNBILLED_READERS } from "@/server/business/invoicing/unbilled";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";

const EMPTY: ChainCounts = {
  clients: null,
  toDraft: null,
  drafts: null,
  open: null,
  waiting: null,
};

const KEYS = Object.keys(CHAIN_HREFS) as ChainKey[];

/** A failed read is no number (never 0), logged by name and code only. */
async function guarded(key: string, read: () => Promise<number | null>): Promise<number | null> {
  try {
    return await read();
  } catch (e) {
    console.error(`business_chain.read_failed: ${key} ${e instanceof Error ? e.name : "unknown"}`);
    return null;
  }
}

async function ChainInner({ current, known }: { current: ChainKey; known?: Partial<ChainCounts> }) {
  const [session, company] = await Promise.all([getPageSession(), getActiveCompany()]);
  const active = session?.active;
  if (!active) return null;
  const { access, organisationId } = active;
  // Slice 12.0: no clients, invoices or money in to move between.
  if (billingOff(access)) return null;
  const appMode = company?.appMode ?? "full";
  const canOpen = Object.fromEntries(
    KEYS.map((key) => [key, canAccessHref(access, CHAIN_HREFS[key], company?.modules)]),
  ) as Record<ChainKey, boolean>;
  // The steps shown decide what is read; the counts are read under the person's own RLS.
  const shown = new Set(buildChain({ current, appMode, canOpen, counts: EMPTY }).map((s) => s.key));
  const folded = canOpen.ready && canOpen.invoices && appMode === "simple";
  const supabase = await createServerSupabase();
  const org = organisationId;

  const wantsQueue = (shown.has("ready") || folded) && hasAnyPack(access, UNBILLED_READERS);
  const wantsInvoices = shown.has("invoices") && hasAnyPack(access, INVOICE_READERS);
  const [clients, toDraft, drafts, open, waiting] = await Promise.all([
    known?.clients !== undefined
      ? known.clients
      : shown.has("clients")
        ? guarded("clients", async () => {
            const { count, error } = await supabase
              .from("clients")
              .select("id", { count: "exact", head: true })
              .eq("organisation_id", org)
              .eq("status", "active");
            if (error) throw error;
            return count;
          })
        : null,
    known?.toDraft !== undefined
      ? known.toDraft
      : wantsQueue
        ? guarded("to_draft", async () => {
            const today = await organisationToday(supabase, org);
            const queue = await loadUnbilledQueue(supabase, org, {
              upTo: defaultUpTo(today),
              billToToday: false,
            });
            return queue.invoiceCount;
          })
        : null,
    known?.drafts !== undefined
      ? known.drafts
      : wantsInvoices
        ? guarded("drafts", async () => {
            const { count, error } = await supabase
              .from("invoices")
              .select("id", { count: "exact", head: true })
              .eq("organisation_id", org)
              .eq("lifecycle", "draft");
            if (error) throw error;
            return count;
          })
        : null,
    known?.open !== undefined
      ? known.open
      : wantsInvoices
        ? guarded("open", async () => {
            const { count, error } = await supabase
              .from("invoice_balances")
              .select("invoice_id", { count: "exact", head: true })
              .eq("organisation_id", org)
              .gt("outstanding_kobo", 0);
            if (error) throw error;
            return count;
          })
        : null,
    known?.waiting !== undefined
      ? known.waiting
      : shown.has("money_in") && hasAnyPack(access, PAYMENT_EDITORS)
        ? guarded("waiting", async () => {
            const { count, error } = await supabase
              .from("bank_statement_lines")
              .select("id", { count: "exact", head: true })
              .eq("organisation_id", org)
              .eq("direction", "credit")
              .eq("status", "new");
            if (error) throw error;
            return count;
          })
        : null,
  ]);
  const steps = buildChain({
    current,
    appMode,
    canOpen,
    counts: { clients, toDraft, drafts, open, waiting },
  });
  return <ChainSteps steps={steps} />;
}

/**
 * The chain at the top of the Clients and billing pages (slice 11.10). It reads the session and
 * its counts, so it sits in its own Suspense boundary and the page doesn't wait for it; the
 * fallback reads no URL or session data. A page that already holds a count passes it in `known`
 * so the number is the one the page itself shows.
 */
export function BusinessChain({
  current,
  known,
}: {
  current: ChainKey;
  known?: Partial<ChainCounts>;
}) {
  return (
    <Suspense fallback={<div aria-hidden className="min-h-14" />}>
      <ChainInner current={current} known={known} />
    </Suspense>
  );
}
