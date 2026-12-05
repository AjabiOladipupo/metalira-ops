/**
 * Query drafts (slice L2.15; owner decision 45 and answer 3 of 3 Dec 2026):
 * - only owner and HR (and a super admin, who holds the HR pack) may ask; line managers ask HR;
 * - the model writes neutral text with placeholders only; words of accusation or outcome, the
 *   employee's name, email addresses and long numbers are refused; the facts, the rule, a request
 *   to explain and a reply-by date are required;
 * - the server fills the placeholders, on the person's page, from the attendance record read as
 *   the person; the model gets counts only and never the signed link;
 * - `queries.raise` stays a screen action (agent false): Lira never raises or sends a query.
 * The database side (owner and HR only, one's own record, another company) is in
 * tests/rls/lira-hr-cards.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { accessFromRole } from "@/lib/access";
import { isLiraFormHref, liraDownloadIn } from "@/lib/lira";
import { ALL_MODULES_ON } from "@/lib/modules";
import {
  REFUSED_DRAFT_WORDS,
  checkQueryDraft,
  draftDates,
  draftProblemText,
  draftSites,
  fillQueryDraft,
} from "@/lib/query-draft";
import type { ManagerRole } from "@/lib/roles";
import { findCapability } from "@/server/capabilities/registry";
import type { ReadContext } from "@/server/capabilities/types";
import type { MutationContext } from "@/server/identity/mutate";
import { queryDraft } from "@/server/lira/reads/query-draft";
import { runLiraRead, takeDownload, type LiraToolContext } from "@/server/lira/tools";
import { prefillFromDraftLink } from "@/server/people/query-draft";
import {
  checkQueryDraftLink,
  queryDraftLinkParams,
  signedQueryDraftLink,
} from "@/server/people/query-draft-link";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const OTHER_USER = "00000000-0000-4000-8000-000000000002";
const WORKER = "00000000-0000-4000-8000-0000000000b1";
const OTHER_WORKER = "00000000-0000-4000-8000-0000000000b2";
const supabase = { marker: "the user's own client" } as unknown as MutationContext["supabase"];

const GOOD = {
  subject: "Lateness on {dates}",
  body: "Dear {worker_first_name},\n\nOur attendance record shows you arrived after your shift start at {site} on {dates}. You are expected to be on post at the start of your rostered shift.\n\nPlease explain in writing the reason for this by {reply_by}.",
};

const WORKERS = [
  { id: WORKER, first_name: "Chidi", last_name: "Okafor", staff_id: "EMP-201" },
  { id: OTHER_WORKER, first_name: "Musa", last_name: "Bello", staff_id: "EMP-202" },
];

const FACTS = {
  firstName: "Chidi",
  dates: ["2026-11-03", "2026-11-05", "2026-11-09"],
  sites: ["Apapa Warehouse 3", "Apapa Warehouse 3", "Gate B"],
};

const deps = {
  today: async () => "2026-12-04",
  now: () => new Date("2026-12-04T10:00:00Z"),
  workers: async () => WORKERS,
  facts: vi.fn(async () => FACTS),
};

function readCtx(role: ManagerRole, access = accessFromRole(role)): ReadContext {
  return {
    supabase,
    organisationId: ORG,
    viewer: { userId: USER, role, modules: ALL_MODULES_ON, businessType: "workforce", access },
  };
}

beforeEach(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
  deps.facts.mockClear();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the wording checks", () => {
  it("accepts a neutral draft with the facts, the rule, a request to explain and a reply-by date", () => {
    expect(checkQueryDraft(GOOD, ["Chidi", "Okafor"])).toEqual([]);
  });

  it("refuses every word of accusation or outcome on the list, in any case and spacing", () => {
    for (const word of REFUSED_DRAFT_WORDS) {
      const spaced = word.replace(/ /g, "  ");
      const body = `${GOOD.body} This may be ${spaced.toUpperCase()}.`;
      expect(checkQueryDraft({ ...GOOD, body }), word).toContainEqual({ kind: "word", word });
    }
  });

  it("refuses a word hidden with invisible characters or fullwidth letters", () => {
    expect(checkQueryDraft({ ...GOOD, body: `${GOOD.body} Dis​missal follows.` })).toContainEqual({
      kind: "word",
      word: "dismissal",
    });
    expect(checkQueryDraft({ ...GOOD, body: `${GOOD.body} ｆｒａｕｄ.` })).toContainEqual({
      kind: "word",
      word: "fraud",
    });
  });

  it("matches whole words only", () => {
    // "sackcloth" isn't "sack", "fireduty" isn't "fired", "policeman" isn't "police".
    const body = `${GOOD.body} Sackcloth, policeman.`;
    expect(checkQueryDraft({ ...GOOD, body }).filter((p) => p.kind === "word")).toEqual([]);
  });

  it("refuses word roots with any ending (review M1)", () => {
    const refused = [
      "dismissing",
      "terminates",
      "suspends",
      "suspension",
      "deductions",
      "penalising",
      "punishable",
      "disciplinary",
      "warnings",
      "sanctions",
      "sacks",
      "steals",
      "stolen",
      "fraudster",
      "cheats",
      "negligently",
      "absconded",
      "insubordination",
      "lies",
      "liars",
      "lying",
    ];
    for (const word of refused) {
      const body = `${GOOD.body} ${word[0]!.toUpperCase()}${word.slice(1)}.`;
      expect(checkQueryDraft({ ...GOOD, body }), word).toContainEqual({ kind: "word", word });
    }
  });

  it("refuses everyday phrases of outcome (review M1)", () => {
    for (const phrase of ["may lead to", "will lead to", "without pay", "loss of pay", "salary"]) {
      const body = `${GOOD.body} This ${phrase} matters.`;
      expect(checkQueryDraft({ ...GOOD, body }), phrase).toContainEqual({
        kind: "word",
        word: phrase,
      });
    }
  });

  it("refuses the review's sample text", () => {
    const body =
      "Repeated lateness may lead to disciplinary proceedings and salary deductions. Explain why you were late on {dates} at {site}; you are expected on time. Reply by {reply_by}.";
    const words = checkQueryDraft({ ...GOOD, body }).flatMap((p) =>
      p.kind === "word" ? [p.word] : [],
    );
    expect(words).toEqual(
      expect.arrayContaining(["may lead to", "salary", "disciplinary", "deductions"]),
    );
  });

  it("lets the neutral template and everyday words through", () => {
    const body = `${GOOD.body} Kindly reply in writing; your supervisor was told. The relief guard stood in. We rely on early arrival, and the policy applies to everyone.`;
    expect(checkQueryDraft({ ...GOOD, body }).filter((p) => p.kind === "word")).toEqual([]);
    expect(checkQueryDraft(GOOD)).toEqual([]);
  });

  it("requires each part: the facts, the rule, a request to explain and the reply-by date", () => {
    const parts = (body: string) =>
      checkQueryDraft({ ...GOOD, body }).flatMap((p) => (p.kind === "missing" ? [p.part] : []));
    expect(parts("Hello {worker_first_name}.")).toEqual(["facts", "rule", "explain", "reply_by"]);
    expect(parts(GOOD.body.replace("{dates}", "recently"))).toEqual(["facts"]);
    expect(parts(GOOD.body.replace("You are expected to", "Please"))).toEqual(["rule"]);
    expect(
      parts(GOOD.body.replace("Please explain in writing the reason for this", "Reply")),
    ).toEqual(["explain"]);
    expect(parts(GOOD.body.replace("{reply_by}", "soon"))).toEqual(["reply_by"]);
  });

  it("allows only the four placeholders, and no stray braces", () => {
    expect(checkQueryDraft({ ...GOOD, body: `${GOOD.body} {staff_id}` })).toContainEqual({
      kind: "placeholder",
      name: "staff_id",
    });
    expect(checkQueryDraft({ ...GOOD, subject: "Lateness {dates" })).toContainEqual({
      kind: "placeholder",
      name: "{",
    });
  });

  it("refuses the employee's own name, an email address and long numbers", () => {
    expect(
      checkQueryDraft({ ...GOOD, body: GOOD.body.replace("{worker_first_name}", "Chidi") }, [
        "Chidi",
        "Okafor",
      ]),
    ).toContainEqual({ kind: "name" });
    expect(
      checkQueryDraft({ ...GOOD, body: `${GOOD.body} Write to hr@example.test.` }).some(
        (p) => p.kind === "text",
      ),
    ).toBe(true);
    expect(
      checkQueryDraft({ ...GOOD, body: `${GOOD.body} Call 08031234567.` }).some(
        (p) => p.kind === "text",
      ),
    ).toBe(true);
  });

  it("tells the model what to change, in one sentence", () => {
    const text = draftProblemText(
      checkQueryDraft({ subject: "Theft", body: "You will be sacked." }),
    );
    expect(text).toContain("words of accusation or outcome (theft, sacked)");
    expect(text).toContain("the facts ({dates})");
    expect(text).toContain("the reply-by date ({reply_by})");
  });
});

describe("filling the placeholders (on the server only)", () => {
  it("writes the dates, the sites, the first name and the reply-by date", () => {
    const filled = fillQueryDraft(GOOD.body, { ...FACTS, replyBy: "2026-12-07" });
    expect(filled).toContain("Dear Chidi,");
    expect(filled).toContain("3 Nov 2026, 5 Nov 2026 and 9 Nov 2026");
    expect(filled).toContain("Apapa Warehouse 3 and Gate B");
    expect(filled).toContain("by 7 Dec 2026");
    expect(fillQueryDraft("{unknown}", { ...FACTS, replyBy: "2026-12-07" })).toBe("{unknown}");
  });

  it("summarises many dates and sites", () => {
    const dates = Array.from({ length: 18 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
    expect(draftDates(dates)).toBe("18 days from 1 Nov 2026 to 18 Nov 2026");
    expect(draftSites(["A", "B", "C", "D"])).toBe("A, B and 2 other sites");
    expect(draftSites([])).toBe("your site");
  });
});

describe("the signed form link", () => {
  const owner = { organisationId: ORG, userId: USER };
  const draft = {
    kind: "lateness" as const,
    from: "2026-11-01",
    to: "2026-11-30",
    replyBy: "2026-12-07",
    ...GOOD,
  };
  const now = new Date("2026-12-04T10:00:00Z");
  const params = (href: string) => queryDraftLinkParams(new URL(href, "https://example.test").hash);

  it("opens the employee's page at the HR file, and is a form link the panel accepts", () => {
    const { href, expiresAt } = signedQueryDraftLink(WORKER, draft, owner, now);
    expect(href.startsWith(`/app/people/${WORKER}#query-draft=`)).toBe(true);
    expect(isLiraFormHref(href)).toBe(true);
    // L2.20 security review L3: the draft is in the fragment, which is never sent to the server:
    // the path and query string the server (and its logs) see carry nothing of it.
    const url = new URL(href, "https://example.test");
    expect(url.search).toBe("");
    expect(`${url.pathname}${url.search}`).toBe(`/app/people/${WORKER}`);
    // The old query-string form is no longer a form link the panel shows.
    const p = params(href);
    expect(
      isLiraFormHref(`/app/people/${WORKER}?draft=${p.draft}&exp=${p.exp}&sig=${p.sig}#hr-file`),
    ).toBe(false);
    expect(
      liraDownloadIn({ href, label: "Query draft", format: "FORM", expiresAt }),
    ).not.toBeNull();
    // A form link is never a PDF or ZIP, and a report link is never a form.
    expect(liraDownloadIn({ href, label: "Query draft", format: "PDF", expiresAt })).toBeNull();
    expect(
      liraDownloadIn({ href: "/app/people/x", label: "Query draft", format: "FORM", expiresAt }),
    ).toBeNull();
  });

  it("carries no name, date of the record or site, only the draft as written", () => {
    const { href } = signedQueryDraftLink(WORKER, draft, owner, now);
    const decoded = Buffer.from(params(href).draft!, "base64url").toString("utf8");
    expect(decoded).toContain("{worker_first_name}");
    expect(decoded).not.toContain("Chidi");
    expect(decoded).not.toContain("Apapa");
  });

  it("works for the person who asked, for this employee, for 15 minutes", () => {
    const { href } = signedQueryDraftLink(WORKER, draft, owner, now);
    expect(checkQueryDraftLink(WORKER, owner, params(href), now)).toEqual({ status: "ok", draft });
    expect(
      checkQueryDraftLink(WORKER, { ...owner, userId: OTHER_USER }, params(href), now).status,
    ).toBe("invalid");
    expect(checkQueryDraftLink(OTHER_WORKER, owner, params(href), now).status).toBe("invalid");
    expect(
      checkQueryDraftLink(WORKER, owner, params(href), new Date("2026-12-04T10:16:00Z")).status,
    ).toBe("expired");
  });

  it("refuses a changed draft or signature", () => {
    const { href } = signedQueryDraftLink(WORKER, draft, owner, now);
    const p = params(href);
    const changed = Buffer.from(
      JSON.stringify({ ...draft, body: `${draft.body} Extra.` }),
      "utf8",
    ).toString("base64url");
    expect(checkQueryDraftLink(WORKER, owner, { ...p, draft: changed }, now).status).toBe(
      "invalid",
    );
    expect(checkQueryDraftLink(WORKER, owner, { ...p, sig: "A".repeat(43) }, now).status).toBe(
      "invalid",
    );
    expect(checkQueryDraftLink(WORKER, owner, { ...p, sig: null }, now).status).toBe("invalid");
  });

  it("splits only a well-formed fragment, with or without its name", () => {
    const { href } = signedQueryDraftLink(WORKER, draft, owner, now);
    const hash = new URL(href, "https://example.test").hash;
    expect(queryDraftLinkParams(hash)).toEqual(params(href));
    expect(queryDraftLinkParams(hash.slice(1))).toEqual(params(href));
    const none = { draft: null, exp: null, sig: null };
    expect(queryDraftLinkParams("#hr-file")).toEqual(none);
    expect(queryDraftLinkParams("#query-draft=a.b")).toEqual(none);
    expect(queryDraftLinkParams("#query-draft=a.b.c.d")).toEqual(none);
    expect(queryDraftLinkParams(`#query-draft=${"a".repeat(5000)}.1.2`)).toEqual(none);
    expect(checkQueryDraftLink(WORKER, owner, queryDraftLinkParams("#hr-file"), now).status).toBe(
      "invalid",
    );
  });
});

describe("queries.draft (the read)", () => {
  it("is a read for owner, super admin and HR only; raising stays on screen", () => {
    const cap = findCapability("queries.draft")!;
    expect(cap.kind).toBe("read");
    expect(cap.agent).toBe(true);
    expect([...cap.roles].sort()).toEqual(["hr", "owner", "super_admin"]);
    expect(findCapability("queries.raise")!.agent).toBe(false);
  });

  it("refuses line managers and other roles before reading anything", async () => {
    const workers = vi.fn(deps.workers);
    for (const role of ["line_manager", "ops_manager", "finance", "admin"] as const) {
      await expect(
        queryDraft(
          readCtx(role),
          { worker: "Chidi Okafor", kind: "lateness", ...GOOD },
          { ...deps, workers },
        ),
      ).rejects.toMatchObject({ code: "forbidden" });
    }
    expect(workers).not.toHaveBeenCalled();
    expect(deps.facts).not.toHaveBeenCalled();
  });

  it("refuses a custom HR role that hides Timesheets", async () => {
    const access = accessFromRole("custom", {
      role: { id: "r1", name: "People desk" },
      packs: ["hr"],
      areas: ["people"],
      liraEnabled: true,
    });
    await expect(
      queryDraft(
        readCtx("custom" as ManagerRole, access),
        { worker: "Chidi Okafor", kind: "lateness", ...GOOD },
        deps,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("refuses wording with accusation words before reading the record", async () => {
    await expect(
      queryDraft(
        readCtx("hr"),
        {
          worker: "Chidi Okafor",
          kind: "lateness",
          subject: GOOD.subject,
          body: `${GOOD.body} Further lateness means dismissal.`,
        },
        deps,
      ),
    ).rejects.toThrow(/accusation or outcome \(dismissal\)/);
    expect(deps.facts).not.toHaveBeenCalled();
  });

  it("gives the model counts and dates of the range only, and a form link for the panel", async () => {
    const out = await queryDraft(
      readCtx("hr"),
      { worker: "emp-201", kind: "lateness", ...GOOD },
      deps,
    );
    expect(deps.facts).toHaveBeenCalledWith(supabase, ORG, {
      workerId: WORKER,
      kind: "lateness",
      from: "2026-11-04",
      to: "2026-12-04",
    });
    expect(out).toMatchObject({
      days: 3,
      sites: 2,
      from: "2026-11-04",
      to: "2026-12-04",
      replyBy: "2026-12-07",
    });
    expect(out.download.format).toBe("FORM");
    const split = takeDownload(out);
    expect(split.download?.href).toBe(out.download.href);
    const toModel = JSON.stringify(split.data);
    for (const hidden of ["Chidi", "Okafor", "Apapa", "Gate B", "sig=", "query-draft=", WORKER]) {
      expect(toModel).not.toContain(hidden);
    }
    expect(toModel).toContain("never raises or sends a query");
  });

  it("refuses when the record has no days for the query", async () => {
    await expect(
      queryDraft(
        readCtx("owner"),
        { worker: "Chidi Okafor", kind: "absence_without_leave", ...GOOD },
        {
          ...deps,
          facts: vi.fn(async () => ({ firstName: "Chidi", dates: [], sites: [] })),
        },
      ),
    ).rejects.toThrow(/No no-show days are on the attendance record/);
  });

  it("refuses an unknown employee, more than 62 days and a reply-by date in the past", async () => {
    const base = { kind: "lateness" as const, ...GOOD };
    await expect(
      queryDraft(readCtx("hr"), { ...base, worker: "Nobody Here" }, deps),
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      queryDraft(readCtx("hr"), { ...base, worker: "Chidi Okafor", from: "2026-09-01" }, deps),
    ).rejects.toThrow(/at most 62 days/);
    await expect(
      queryDraft(readCtx("hr"), { ...base, worker: "Chidi Okafor", replyBy: "2026-12-01" }, deps),
    ).rejects.toThrow(/reply-by date/);
  });

  it("is refused at execution for a line manager, before reading", async () => {
    const toolCtx: LiraToolContext = {
      supabase,
      userId: USER,
      organisationId: ORG,
      role: "line_manager",
      modules: ALL_MODULES_ON,
      businessType: "workforce",
    };
    const read = vi.fn(async () => ({}));
    const out = await runLiraRead(toolCtx, { ...findCapability("queries.draft")!, read }, {});
    expect(out.ok).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the prefilled New query form", () => {
  const owner = { organisationId: ORG, userId: USER };
  const draft = {
    kind: "lateness" as const,
    from: "2026-11-01",
    to: "2026-11-30",
    replyBy: "2026-12-07",
    ...GOOD,
  };

  function pageCtx(
    role: ManagerRole,
    rows: unknown = {
      first_name: "Chidi",
      days: [
        { work_date: "2026-11-03", site_name: "Apapa Warehouse 3" },
        { work_date: "2026-11-05", site_name: "Gate B" },
      ],
    },
  ) {
    const rpc = vi.fn(async () => ({ data: rows, error: null }));
    return {
      rpc,
      ctx: {
        supabase: { rpc } as never,
        organisationId: ORG,
        userId: USER,
        access: accessFromRole(role),
      },
    };
  }

  function paramsOf(href: string) {
    return queryDraftLinkParams(new URL(href, "https://example.test").hash);
  }

  it("fills the form from the record read as the person", async () => {
    const { href } = signedQueryDraftLink(WORKER, draft, owner);
    const { ctx, rpc } = pageCtx("hr");
    const out = await prefillFromDraftLink(ctx, WORKER, paramsOf(href), "2026-12-04");
    expect(out.status).toBe("ok");
    if (out.status !== "ok") return;
    expect(out.prefill.kind).toBe("lateness");
    expect(out.prefill.subject).toBe("Lateness on 3 Nov 2026 and 5 Nov 2026");
    expect(out.prefill.body).toContain("Dear Chidi,");
    expect(out.prefill.body).toContain("Apapa Warehouse 3 and Gate B");
    expect(out.prefill.replyBy).toBe("2026-12-07");
    expect(rpc).toHaveBeenCalledWith("lira_query_draft_facts", {
      p_organisation_id: ORG,
      p_worker_id: WORKER,
      p_kind: "lateness",
      p_from: "2026-11-01",
      p_to: "2026-11-30",
    });
  });

  it("is refused for a line manager, and for a link made by someone else", async () => {
    const { href } = signedQueryDraftLink(WORKER, draft, owner);
    const lm = pageCtx("line_manager");
    expect((await prefillFromDraftLink(lm.ctx, WORKER, paramsOf(href), "2026-12-04")).status).toBe(
      "refused",
    );
    expect(lm.rpc).not.toHaveBeenCalled();
    const other = pageCtx("hr");
    const otherCtx = { ...other.ctx, userId: OTHER_USER };
    expect(
      (await prefillFromDraftLink(otherCtx, WORKER, paramsOf(href), "2026-12-04")).status,
    ).toBe("invalid");
    expect(other.rpc).not.toHaveBeenCalled();
  });

  it("says when the record has no days left or the reply-by date has passed", async () => {
    const { href } = signedQueryDraftLink(WORKER, draft, owner);
    const empty = pageCtx("hr", { first_name: "Chidi", days: [] });
    expect(
      (await prefillFromDraftLink(empty.ctx, WORKER, paramsOf(href), "2026-12-04")).status,
    ).toBe("empty");
    const late = pageCtx("hr");
    expect(
      (await prefillFromDraftLink(late.ctx, WORKER, paramsOf(href), "2026-12-08")).status,
    ).toBe("expired");
  });
});
