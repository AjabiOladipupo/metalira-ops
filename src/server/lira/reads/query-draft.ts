import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canSeeArea, hasAnyPack } from "@/lib/access";
import { addDays, formatDate } from "@/lib/dates";
import { DEFAULT_REPLY_DAYS, MAX_REPLY_DAYS, QUERY_KIND_LABELS, QUERY_LIMITS } from "@/lib/queries";
import { checkQueryDraft, draftProblemText, DRAFT_KINDS } from "@/lib/query-draft";
import { viewerAccess, type ReadContext } from "@/server/capabilities/types";
import { organisationToday } from "@/server/business/contracts-data";
import { MutationError } from "@/server/identity/mutate";
import { QUERY_DRAFTERS } from "@/server/people/queries";
import { filledDraft, loadDraftFacts, type LoadedFacts } from "@/server/people/query-draft";
import { signedQueryDraftLink } from "@/server/people/query-draft-link";
import { readAllById } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { withViewer } from "./context";

/**
 * `queries.draft` (slice L2.15; owner decision 45 and answer 3 of 3 Dec 2026): neutral query
 * wording for HR or the owner to edit and raise themselves.
 *
 * - The model writes the subject and text with placeholders only ({worker_first_name}, {dates},
 *   {site}, {reply_by}); it never gets the employee's details, the dates or the sites.
 * - The server checks the wording (`checkQueryDraft`: no words of accusation or outcome; the
 *   facts, the rule or expectation, a request to explain and the reply-by date present; no names,
 *   numbers or addresses), reads the facts as the person (public.lira_query_draft_facts: owner and
 *   HR only, line managers refused), and makes a link to the employee's page signed for the person
 *   and company. The link is taken out before the model sees the result and shown as an "Open the
 *   form" button: the New query form opens with the placeholders filled, on the server.
 * - Nothing is saved or sent. Lira never raises a query (`queries.raise` stays agent false).
 *
 * The model gets counts only: how many days, at how many sites, the range and the reply-by date.
 */

type Client = SupabaseClient<Database>;

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const date = z.preprocess(blank, z.iso.date("Give a date as YYYY-MM-DD").optional());

export const queryDraftInput = z.object({
  worker: z
    .string()
    .trim()
    .min(1, "Name the employee")
    .max(120)
    .describe("The employee's full name or staff ID, as the person gave it."),
  kind: z
    .enum(DRAFT_KINDS)
    .describe("lateness (late days) or absence_without_leave (no-show days)."),
  from: date.describe("First day the query covers, YYYY-MM-DD. Leave out for the last 30 days."),
  to: date.describe("Last day the query covers, YYYY-MM-DD. Leave out for today."),
  replyBy: date.describe("Reply-by date, YYYY-MM-DD. Leave out for 3 days from today."),
  subject: z
    .string()
    .trim()
    .min(3)
    .max(QUERY_LIMITS.subject.max)
    .describe("A neutral subject, for example: Lateness on {dates}."),
  body: z
    .string()
    .trim()
    .min(3)
    .max(QUERY_LIMITS.body.max)
    .describe(
      "Neutral text using only the placeholders {worker_first_name}, {dates}, {site} and {reply_by}. It states the facts ({dates}, {site}), the rule or what is expected, asks the employee to explain, and asks for a reply by {reply_by}. No names, numbers or contact details; no accusation and no outcome.",
    ),
});

export interface QueryDraftDeps {
  today?: (supabase: Client, organisationId: string) => Promise<string>;
  now?: () => Date;
  facts?: typeof loadDraftFacts;
  workers?: (
    supabase: Client,
    organisationId: string,
  ) => Promise<{ id: string; first_name: string; last_name: string; staff_id: string | null }[]>;
}

const keyOf = (text: string) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

async function loadWorkers(supabase: Client, organisationId: string) {
  // Everybody: two people with one name are told apart only when both are read.
  const { data, error } = await readAllById(() =>
    supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", organisationId),
  );
  if (error) {
    throw new MutationError("failed", "Could not read the employees.", {}, { cause: error });
  }
  return data;
}

/** The draft's link and what the model may know: counts, the range and the reply-by date. */
export async function queryDraft(
  readCtx: ReadContext,
  input: z.input<typeof queryDraftInput>,
  deps: QueryDraftDeps = {},
) {
  const ctx = withViewer(readCtx);
  const access = viewerAccess(ctx.viewer);
  // Decision 45: owner and HR only, in this read's own list (the database checks it again).
  if (!hasAnyPack(access, QUERY_DRAFTERS)) {
    throw new MutationError(
      "forbidden",
      "Only HR or an owner can ask Lira to draft a query. Line managers ask HR.",
    );
  }
  if (!canSeeArea(access, "people") || !canSeeArea(access, "timesheets")) {
    throw new MutationError("forbidden", "People or Timesheets is hidden for your role.");
  }
  const data = queryDraftInput.parse(input ?? {});
  const { supabase, organisationId } = ctx;
  const today = await (deps.today ?? organisationToday)(supabase, organisationId);
  const to = data.to ?? today;
  const from = data.from ?? addDays(to, -30);
  if (to > today) throw new MutationError("invalid", "Choose days up to today.");
  if (from > to) throw new MutationError("invalid", "The start date is after the end date.");
  if (addDays(from, 62) < to) throw new MutationError("invalid", "Choose at most 62 days.");
  const replyBy = data.replyBy ?? addDays(today, DEFAULT_REPLY_DAYS);
  if (replyBy < today || replyBy > addDays(today, MAX_REPLY_DAYS)) {
    throw new MutationError(
      "invalid",
      `Choose a reply-by date from today to ${MAX_REPLY_DAYS} days ahead.`,
    );
  }

  const rows = await (deps.workers ?? loadWorkers)(supabase, organisationId);
  const key = keyOf(data.worker);
  const byStaffId = rows.filter((w) => w.staff_id && keyOf(w.staff_id) === key);
  const found =
    byStaffId.length > 0
      ? byStaffId
      : rows.filter((w) => keyOf(`${w.first_name} ${w.last_name}`) === key);
  if (found.length === 0) throw new MutationError("invalid", "No employee has that name.");
  if (found.length > 1) {
    throw new MutationError("invalid", "More than one employee has that name. Give the staff ID.");
  }
  const worker = found[0]!;

  // The wording first: nothing is read for a draft that can't be offered.
  const problems = checkQueryDraft(data, [worker.first_name, worker.last_name]);
  if (problems.length > 0) throw new MutationError("invalid", draftProblemText(problems));

  const facts: LoadedFacts = await (deps.facts ?? loadDraftFacts)(supabase, organisationId, {
    workerId: worker.id,
    kind: data.kind,
    from,
    to,
  });
  const what = data.kind === "lateness" ? "late days" : "no-show days";
  if (facts.dates.length === 0) {
    throw new MutationError(
      "invalid",
      `No ${what} are on the attendance record from ${formatDate(from)} to ${formatDate(to)}, so there are no facts for this query.`,
    );
  }
  const draft = {
    kind: data.kind,
    from,
    to,
    replyBy,
    subject: data.subject,
    body: data.body,
  };
  if (!filledDraft(draft, facts)) {
    throw new MutationError(
      "invalid",
      "Once the dates are filled in the draft is too long. Shorten it or choose fewer days.",
    );
  }
  const link = signedQueryDraftLink(
    worker.id,
    draft,
    { organisationId, userId: ctx.viewer.userId },
    (deps.now ?? (() => new Date()))(),
  );
  return {
    kind: QUERY_KIND_LABELS[data.kind],
    days: new Set(facts.dates).size,
    sites: new Set(facts.sites).size,
    from,
    to,
    replyBy,
    note: "An Open the form button is under this answer; it works for 15 minutes, for this person only. The New query form opens with the employee's details and dates filled in. The person checks every word, edits it and sends it themselves: Lira never raises or sends a query.",
    download: {
      href: link.href,
      label: `Query draft: ${QUERY_KIND_LABELS[data.kind]}`,
      format: "FORM" as const,
      expiresAt: link.expiresAt,
    },
  };
}
