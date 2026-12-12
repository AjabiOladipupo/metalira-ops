/**
 * Slice 9.3 (docs/PHASE_9.md "What 9.3 built"): the legal documents the app shows, the lawyer's
 * approval switch, the public pages, the DPA's acceptance logic, and the notice wording.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/server/legal/dpa-actions", () => ({ acceptDpaAction: vi.fn() }));

import { DataProtection } from "@/app/app/_company/data-protection";
import { LegalPage } from "@/app/legal/legal-page";
import {
  CUSTOMER_DPA,
  LEGAL_DOCUMENTS,
  PAYMENTS_PROVIDER_TOKEN,
  WORKER_PRIVACY_NOTICE,
  dpaState,
  isDraftVersion,
  legalTextApproved,
  showsDraftBadge,
} from "@/lib/legal/documents";
import { parseLegalMarkdown } from "@/lib/legal/markdown";
import {
  APP_NOTICE,
  APP_NOTICE_APPROVED,
  CONSENT_KINDS,
  CONSENT_NOTICES,
} from "@/lib/messages/consent";
import { workerMessages } from "@/lib/messages/worker";
import { PAYMENTS_PROVIDER_LEGAL_NAME } from "@/server/billing/legal-provider";
import {
  legalDocsApproved,
  legalDocumentApproved,
  legalDocumentText,
} from "@/server/legal/approved";
import { acceptDpaAtSignUp, acceptDpaSpecFor } from "@/server/legal/dpa";

const ROOT = join(__dirname, "..", "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("the legal texts", () => {
  it("are the Markdown in docs/legal/, with the provider's name as a placeholder", () => {
    const files = {
      worker_privacy: "docs/legal/worker-privacy-notice.md",
      customer_dpa: "docs/legal/customer-dpa.md",
    } as const;
    for (const doc of LEGAL_DOCUMENTS) {
      const md = read(files[doc.key]);
      // Run `node scripts/legal/sync-texts.mjs` after editing the Markdown.
      expect(doc.text, doc.key).toBe(md.replace(/Monnify/g, PAYMENTS_PROVIDER_TOKEN));
      expect(doc.text).not.toMatch(/monnify/i);
    }
  });

  it("each carry the draft banner and the version the app records", () => {
    for (const doc of LEGAL_DOCUMENTS) {
      expect(doc.text).toContain("**DRAFT, not approved: for the owner's lawyer.**");
      expect(doc.text).toContain(`Version ${doc.version},`);
      expect(isDraftVersion(doc.version)).toBe(true);
    }
    for (const path of ["docs/legal/dpia.md", "docs/legal/ropa.md", "docs/legal/README.md"]) {
      expect(read(path)).toMatch(/DRAFTS?, not approved: for the owner's lawyer/);
    }
  });

  it("are never known to the database while drafts (review M1)", () => {
    const migration = read("supabase/migrations/20261212140000_legal_documents.sql");
    expect(migration).not.toMatch(/\('(customer_dpa|worker_privacy)', '0\./);
    // The acceptance refuses any 0.x whatever the known list says.
    expect(migration).toContain("p_version ~ '^0\\.'");
    // App notice 3.0 waits for the approval migration too (review L8).
    expect(migration).not.toContain("('app_notice', '3.0')");
  });

  it("claim no Standard Contractual Clauses with OpenRouter until the owner confirms them", () => {
    for (const doc of LEGAL_DOCUMENTS) {
      expect(doc.text).not.toMatch(/OpenRouter[^.]*under standard contractual clauses/i);
    }
  });

  it("fill in the provider's name on the server", () => {
    const text = legalDocumentText(CUSTOMER_DPA);
    expect(text).not.toContain(PAYMENTS_PROVIDER_TOKEN);
    expect(text).toContain(PAYMENTS_PROVIDER_LEGAL_NAME);
  });
});

describe("the legal Markdown reader", () => {
  it("reads headings, paragraphs, lists and tables, and never HTML or outside links", () => {
    const blocks = parseLegalMarkdown(
      [
        "# Title",
        "",
        "## Part",
        "A wrapped",
        "paragraph with **bold**.",
        "",
        "- one",
        "  continued",
        "- [ ] two",
        "",
        "1. first",
        "2. second",
        "",
        "| A | B |",
        "|---|---|",
        "| x | <script>y</script> |",
        "",
        "[out](https://evil.example) [in](/app/settings)",
      ].join("\n"),
      ["/app/settings"],
    );
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "heading",
      "paragraph",
      "bullets",
      "numbered",
      "table",
      "paragraph",
    ]);
    expect(blocks[0]).toMatchObject({ level: 1 });
    expect(blocks[1]).toMatchObject({ level: 2 });
    expect(blocks[2]).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "A wrapped paragraph with " },
        { type: "strong", text: "bold" },
        { type: "text", text: "." },
      ],
    });
    expect(blocks[3]).toMatchObject({
      items: [[{ text: "one continued" }], [{ text: "two" }]],
    });
    expect(JSON.stringify(blocks[5])).toContain("<script>y</script>");
    expect(blocks[6]).toMatchObject({
      content: [
        { type: "text", text: "out " },
        { type: "link", href: "/app/settings", text: "in" },
      ],
    });
  });

  it("reads both served documents into headings and tables without losing text", () => {
    for (const doc of LEGAL_DOCUMENTS) {
      const blocks = parseLegalMarkdown(doc.text);
      expect(blocks[0]).toMatchObject({ type: "heading", level: 1 });
      expect(blocks.some((b) => b.type === "table")).toBe(true);
      const html = renderToStaticMarkup(<LegalPage doc={doc} />);
      expect(html).not.toContain(PAYMENTS_PROVIDER_TOKEN);
      expect(html).not.toContain("<script");
    }
  });
});

describe("the lawyer's approval switch", () => {
  it("is on only when LEGAL_DOCS_APPROVED is exactly true", () => {
    expect(legalDocsApproved({} as NodeJS.ProcessEnv)).toBe(false);
    expect(legalDocsApproved({ LEGAL_DOCS_APPROVED: "1" } as unknown as NodeJS.ProcessEnv)).toBe(
      false,
    );
    expect(legalDocsApproved({ LEGAL_DOCS_APPROVED: "yes" } as unknown as NodeJS.ProcessEnv)).toBe(
      false,
    );
    expect(
      legalDocsApproved({ LEGAL_DOCS_APPROVED: " true " } as unknown as NodeJS.ProcessEnv),
    ).toBe(true);
  });

  it("decides the Draft badge: always for a 0.x version, else only while off", () => {
    expect(showsDraftBadge({ version: "0.1" }, false)).toBe(true);
    expect(showsDraftBadge({ version: "0.1" }, true)).toBe(true);
    expect(showsDraftBadge({ version: "1.0" }, false)).toBe(true);
    expect(showsDraftBadge({ version: "1.0" }, true)).toBe(false);
  });

  it("shows the public pages with the Draft badge while off", () => {
    vi.stubEnv("LEGAL_DOCS_APPROVED", "");
    for (const doc of [WORKER_PRIVACY_NOTICE, CUSTOMER_DPA]) {
      const html = renderToStaticMarkup(<LegalPage doc={doc} />);
      expect(html).toContain('data-draft="yes"');
      expect(html).toContain(`Version ${doc.version}`);
      expect(html).toContain("Draft");
      expect(html).toContain(doc.title);
    }
    vi.unstubAllEnvs();
  });
});

describe("the DPA's acceptance", () => {
  it("is finalising while the switch is off, whatever was accepted", () => {
    expect(dpaState(false, [])).toBe("finalising");
    expect(dpaState(false, ["0.1"])).toBe("finalising");
  });

  it("is finalising for a 0.x draft even with the switch on (review M1)", () => {
    expect(dpaState(true, [], "0.1")).toBe("finalising");
    expect(dpaState(true, ["0.1"], "0.2")).toBe("finalising");
    expect(legalTextApproved({ version: "0.1" }, true)).toBe(false);
    expect(legalTextApproved({ version: "1.0" }, false)).toBe(false);
    expect(legalTextApproved({ version: "1.0" }, true)).toBe(true);
    expect(legalTextApproved(CUSTOMER_DPA, true)).toBe(false);
  });

  it("asks once per major version once approved", () => {
    expect(dpaState(true, [], "1.0")).toBe("ask");
    expect(dpaState(true, ["1.0"], "1.0")).toBe("accepted");
    expect(dpaState(true, ["1.0"], "1.2")).toBe("accepted");
    expect(dpaState(true, ["0.1"], "1.0")).toBe("ask");
    expect(dpaState(true, ["1.0", "0.1"], "1.3")).toBe("accepted");
    expect(dpaState(true, ["x"], "1.0")).toBe("ask");
  });

  it("records nothing with the switch off: the database is never called", async () => {
    const rpc = vi.fn();
    const supabase = { rpc } as never;
    await expect(
      acceptDpaSpecFor(() => false).run({
        supabase,
        organisationId: "org",
        userId: "user",
        role: "owner",
        data: { version: CUSTOMER_DPA.version, accept: "yes" },
      } as never),
    ).rejects.toMatchObject({
      code: "invalid",
      message: "The DPA is being finalised; you'll be asked to accept it.",
    });
    expect(await acceptDpaAtSignUp(supabase, "org", true, false)).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("never sends a draft or another version, even with the switch on (review M1)", async () => {
    const rpc = vi.fn();
    const supabase = { rpc } as never;
    const spec = acceptDpaSpecFor(() => true);
    for (const version of ["9.9", "0.1", CUSTOMER_DPA.version]) {
      await expect(
        spec.run({
          supabase,
          organisationId: "org",
          userId: "user",
          role: "owner",
          data: { version, accept: "yes" },
        } as never),
      ).rejects.toMatchObject({ code: "invalid" });
    }
    // The shipped DPA is a 0.x draft: sign-up records nothing even when ticked with the switch on.
    expect(await acceptDpaAtSignUp(supabase, "org", true, true)).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    // The default reads the switch and the version together.
    vi.stubEnv("LEGAL_DOCS_APPROVED", "true");
    expect(legalDocumentApproved(CUSTOMER_DPA)).toBe(false);
    expect(legalDocumentApproved({ version: "1.0" })).toBe(true);
    vi.unstubAllEnvs();
    expect(spec.roles).toEqual(["owner"]);
    expect(spec.area).toBe("settings");
    expect(spec.schema.safeParse({ version: "0.1" }).success).toBe(false);
  });

  it("shows the finalising line, an accepted line, or the owner's form", () => {
    const base = {
      version: "0.1",
      draft: true,
      acceptances: [],
      dpaHref: "/legal/dpa",
      noticeHref: "/legal/worker-privacy",
    };
    const finalising = renderToStaticMarkup(
      <DataProtection {...base} state="finalising" canAccept />,
    );
    expect(finalising).toContain("The DPA is being finalised; you&#x27;ll be asked to accept it.");
    expect(finalising).not.toContain("Accept the agreement");
    expect(finalising).toContain("Draft");

    const ask = renderToStaticMarkup(<DataProtection {...base} state="ask" canAccept />);
    expect(ask).toContain("Accept the agreement");
    const askAdmin = renderToStaticMarkup(
      <DataProtection {...base} state="ask" canAccept={false} />,
    );
    expect(askAdmin).toContain("An owner accepts the agreement for the company.");

    const accepted = renderToStaticMarkup(
      <DataProtection
        {...base}
        state="accepted"
        canAccept
        acceptances={[{ version: "0.1", acceptedAt: "2026-12-12T09:00:00Z", byYou: true }]}
      />,
    );
    expect(accepted).toContain("Accepted for the company by you on 12 Dec 2026");
  });
});

describe("notice wording, not consent wording (CLAUDE.md rule 9)", () => {
  it("says location is recorded at checkpoint scans too (review M2)", () => {
    expect(CONSENT_NOTICES.location.body[0]).toContain(
      "when you clock in or out, or scan a patrol checkpoint",
    );
    expect(APP_NOTICE.body[0]).toContain("when you clock in or out, or scan a patrol checkpoint");
    expect(APP_NOTICE_APPROVED.body[0]).toContain("scan a patrol checkpoint");
  });

  it("keeps the worker app notice at 2.1 while the Worker Privacy Notice is a draft (review M1)", async () => {
    vi.stubEnv("LEGAL_DOCS_APPROVED", "true");
    const { currentAppNotice } = await import("@/server/workforce/app-notice");
    expect(currentAppNotice().version).toBe("2.1");
    vi.unstubAllEnvs();
  });

  it("for the location and selfie notices and the screens around them", () => {
    for (const kind of CONSENT_KINDS) {
      const notice = CONSENT_NOTICES[kind];
      expect(notice.version).toBe("1.1");
      expect(`${notice.body.join(" ")} ${notice.agree}`).not.toMatch(/consent|agree/i);
    }
    const c = workerMessages.consent;
    const words = [
      c.meLinkHint,
      c.intro,
      c.declineNote,
      c.agree,
      c.withdraw,
      c.agreedOn("1 Dec 2026"),
      c.notAgreed,
      c.withdrawnOn("1 Dec 2026"),
      c.agreed,
      c.left,
      workerMessages.clock.consentTitle,
      workerMessages.clock.consentLine,
      workerMessages.clock.consentDeclined,
      workerMessages.crew.photoNoConsent(1),
      workerMessages.crew.photoNoConsent(2),
      workerMessages.checkpoint.consentTitle,
      workerMessages.checkpoint.consentLine,
      workerMessages.checkpoint.refused.no_consent,
      workerMessages.incident.photoNoticeOffline,
    ];
    for (const text of words) expect(text).not.toMatch(/consent|agree/i);
  });
});
