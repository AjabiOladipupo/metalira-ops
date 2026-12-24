/**
 * Slice 2.2b, the server's part of a job offer: a link's secret and what is looked up, one answer and one
 * time for every link that doesn't open, the emails' words, and the PDF that never says "signed".
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { LINK_ACCEPTANCE, NEVER_PAY, OFFER_STATES, OFFER_STATE_LABELS } from "@/lib/offers";
import { scrubEvent } from "@/lib/observability/scrub";

import { pdfPages } from "../pdf/extract";

const calls: { fn: string; args: Record<string, unknown> }[] = [];
let answers: Record<string, unknown> = {};
let failing = false;
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({
  connection: async () => undefined,
  after: () => undefined,
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-real-ip": "10.0.0.9" }) }));
vi.mock("@/server/people/offer-files", () => ({ ensureOfferPdf: async () => "f".repeat(64) }));
vi.mock("@/server/people/offer-notices", () => ({ afterOfferAnswered: async () => undefined }));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return failing
        ? { data: null, error: { code: "57014" } }
        : { data: answers[fn] ?? null, error: null };
    },
  }),
}));

const { ANSWER_AFTER_MS, newOfferSecret, offerUrl, openOffer } =
  await import("@/server/people/offer-links");
const { answerOfferAction, openOfferAction } = await import("@/server/people/offer-public-actions");
const { renderLetterPdf } = await import("@/server/people/letter-pdf");
const { clientSenderName, namesMetalira } = await import("@/server/email/send");

const LINK = "1c9f5a7e-3c1d-4e2f-9a8b-7c6d5e4f3a2b";
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const found = {
  organisation_id: "00000000-0000-4000-8000-000000000001",
  offer_id: "00000000-0000-4000-8000-000000000002",
  status: "sent",
  name: "Offer",
  company_name: "Acme",
  person_name: "Ada Eze",
  body: "Hello.",
  body_sha256: "a".repeat(64),
  signer_name: "Ngozi",
  signer_role: "HR",
  typed_name: null,
  decline_reason: null,
  answered_at: null,
};

beforeEach(() => {
  calls.length = 0;
  answers = {};
  failing = false;
});

describe("a link", () => {
  it("has 256 bits of secret, and only its fingerprint is looked up", async () => {
    const { secret, hash } = newOfferSecret();
    expect(Buffer.from(secret, "base64url")).toHaveLength(32);
    expect(hash).toBe(sha(secret));
    expect(newOfferSecret().secret).not.toBe(secret);
    const token = offerUrl(LINK, secret).split("/letter/")[1]!;
    answers.open_offer = found;
    const opened = await openOffer({ token, email: "ada@example.test", headers: new Headers() });
    expect(opened).toMatchObject({ offer: { state: "sent", pdfSha256: "f".repeat(64) } });
    expect(calls[0]!.args).toMatchObject({ p_link_id: LINK, p_token_hash: hash });
    expect(JSON.stringify(calls)).not.toContain(secret);
    expect(calls[0]!.args.p_address).toMatch(/^[0-9a-f]{64}$/);
  });

  it("counts nobody without a network address on Vercel, so nothing opens there", async () => {
    vi.stubEnv("VERCEL", "1");
    await openOffer({ token: "x", email: "x", headers: new Headers() });
    expect(calls[0]!.args.p_address).toBeUndefined();
    vi.unstubAllEnvs();
  });

  it("is taken out of error reports", () => {
    const token = `${LINK}.${"S".repeat(43)}`;
    const event = scrubEvent({
      transaction: `GET /letter/${token}`,
      request: { url: `https://ops.example.com/letter/${token}/file` },
      breadcrumbs: [{ data: { to: `/letter/${token}` } }],
    });
    expect(JSON.stringify(event)).not.toContain(token);
    expect(JSON.stringify(event)).not.toContain(LINK);
  });
});

describe("what doesn't open", () => {
  it("gives one answer in one time, whatever was wrong, and asks the database each time", async () => {
    const said = new Set<string>();
    for (const token of [
      `${LINK}.${"A".repeat(43)}`,
      "not-a-link",
      "",
      `${LINK}.short`,
      "x".repeat(5_000),
    ]) {
      const at = performance.now();
      const r = await openOfferAction({ token, email: "ada@example.test" });
      expect(performance.now() - at).toBeGreaterThanOrEqual(ANSWER_AFTER_MS - 20);
      expect(r.ok).toBe(false);
      said.add(JSON.stringify(r));
    }
    said.add(JSON.stringify(await openOfferAction(null)));
    said.add(
      JSON.stringify(
        await answerOfferAction({
          token: "x",
          email: "y",
          answer: "accepted",
          agreed: true,
        }),
      ),
    );
    expect([...said]).toHaveLength(1);
    expect([...said][0]).toContain("or try again in an hour");
    expect([...said][0]).not.toMatch(/expired|wrong link|withdrawn|company/i);
    expect(calls).toHaveLength(7);
  }, 20_000);

  it("a success takes as long, and a fault says only to try again", async () => {
    answers.open_offer = found;
    const at = performance.now();
    expect((await openOfferAction({ token: `${LINK}.${"A".repeat(43)}`, email: "a" })).ok).toBe(
      true,
    );
    expect(performance.now() - at).toBeGreaterThanOrEqual(ANSWER_AFTER_MS - 20);
    failing = true;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const r = await openOfferAction({ token: `${LINK}.${"A".repeat(43)}`, email: "a@b.test" });
    expect(r).toEqual({ ok: false, message: "That didn't work. Try again in a minute." });
    expect(JSON.stringify(quiet.mock.calls)).not.toMatch(/a@b\.test|AAAA/);
    quiet.mockRestore();
  });

  it("an answer that was refused says what to do, beside the field", async () => {
    answers.answer_offer = "name";
    expect(await answerOfferAction({ token: "x", email: "y", answer: "accepted" })).toMatchObject({
      ok: false,
      field: "typedName",
    });
    answers.answer_offer = "withdrawn";
    expect(await answerOfferAction({ token: "x", email: "y", answer: "accepted" })).toEqual({
      ok: true,
      state: "withdrawn",
    });
  });
});

describe("words", () => {
  it("an acceptance by link is never called a signature", async () => {
    for (const s of OFFER_STATES.filter((x) => !["joining", "joined"].includes(x))) {
      expect(OFFER_STATE_LABELS[s]).not.toMatch(/sign/i);
    }
    expect(LINK_ACCEPTANCE).toMatch(/Nobody signed in.*weaker than signing/);
    const pages = await pdfPages(
      await renderLetterPdf(
        {
          name: "Offer of work",
          kind: "sign",
          body: "Hello.",
          companyName: "Acme",
          companyAddress: null,
          personName: "Ada Eze",
          staffId: null,
          signerName: "Ngozi HR",
          signerRole: "HR",
          signerEmail: "hr@example.test",
          sentAt: "2026-12-24T09:00:00Z",
          logoPng: null,
          documentStyle: null,
        },
        null,
        {
          typedName: "ada eze",
          statement: "I accept this offer",
          at: "2026-12-25T09:00:00Z",
          email: "ada@example.test",
          linkSentAt: "2026-12-24T09:00:00Z",
          pdfSha256: "ab".repeat(32),
          bodySha256: "cd".repeat(32),
        },
      ),
    );
    const facts = pages.at(-1)!;
    expect(facts).toContain("Accepted from an emailed link");
    expect(facts).toContain("Nobody signed in");
    expect(facts).toContain("ada@example.test");
    expect(facts).not.toMatch(/Signed electronically|Signed by|staff ID|null/);
  }, 30_000);

  it("nor on the screens, in the help or the lawyer's list: they sign it in the app, never again", () => {
    for (const file of [
      "src/app/(auth)/letter/[token]/offer-page.tsx",
      "src/app/app/people/letters/offers/new/offer-form.tsx",
      "src/app/app/people/letters/offers/[id]/page.tsx",
      "src/app/app/people/letters/offers/_components/offer-forms.tsx",
      "content/help/job-offers.md",
      "docs/RULES_NIGERIA.md",
    ]) {
      const text = readFileSync(file, "utf8").replace(/\s+/g, " ");
      expect(text, file).not.toMatch(/sign (it|this|the same|that)( same)?( letter)? again/i);
    }
    const page = readFileSync("src/app/(auth)/letter/[token]/offer-page.tsx", "utf8");
    // Beside the letter, whatever its state.
    expect(page.indexOf("{NEVER_PAY}")).toBeGreaterThan(page.indexOf('data-testid="opened-offer"'));
    expect(NEVER_PAY).toBe("Never pay anybody for a job. Metalira doesn't check this company.");
  });

  it.each([
    "Metalira",
    "Meta Lira Technology LTD",
    "METAL1RA support",
    "Меtаlіrа",
    "Metaliŗa",
    "M.e.t.a.l.i.r.a",
    "rnetalira",
    "Metall1ra",
    "Metallira",
    "Metaliira",
    "Metalyra",
    "ᴍetalira",
    "Meta-Lira Support",
    "MetaliraOps",
  ])("no email calls the company or the sender %j", (name) => {
    expect(namesMetalira(name)).toBe(true);
    expect(clientSenderName(name)).toBe("Invoice via Metalira Ops");
  });
  it("an ordinary name is left alone", () => {
    for (const name of [
      "Metal Works Ltd",
      "Metal Iran Ltd",
      "Metal Iragbiji Works",
      "Kemet Alira Foods",
      "Metaira Ltd",
      "Amira Foods",
      "Coastline Guards",
      "Ọláolúwa Bakery",
    ]) {
      expect(namesMetalira(name), name).toBe(false);
    }
  });

  it("the email names the company, the sender and the address, and nothing of the offer", async () => {
    const { OfferLinkEmail, offerLinkSubject } =
      await import("@/server/email/templates/offer-link");
    const { render } = await import("@react-email/render");
    const html = await render(
      OfferLinkEmail({
        organisationName: "Acme",
        senderName: "Ngozi HR",
        email: "ada@example.test",
        url: "https://ops.example.com/letter/x",
        expiresAt: "2027-01-07T09:00:00Z",
        appUrl: "https://ops.example.com",
      }),
    );
    expect(offerLinkSubject("Acme")).toBe("Acme sent you a letter");
    for (const w of [
      "Ngozi HR",
      "Acme",
      "ada@example.test",
      "never asks for a password",
      "7 Jan 2027",
    ]) {
      expect(html.replace(/<!-- -->/g, "")).toContain(w);
    }
    expect(html).not.toMatch(/job|pay\b|accept|decline/i);
  });
});

describe("copy of what we hold, for an address an offer went to by mistake", () => {
  it("says so in a list of its own, with no offer and no PDF", async () => {
    const { heldAboutAddressZip } = await import("@/server/people/offer-file-routes");
    const pdf = vi.fn();
    const zip = Buffer.from(
      await heldAboutAddressZip(
        {
          email: "person@example.test",
          company_name: "Palmgrove Foods",
          by_mistake: [
            {
              sent_at: "2027-01-12T09:00:00Z",
              found_at: "2027-01-13T09:00:00Z",
              answer: "declined",
              answered_at: "2027-01-12T10:00:00Z",
              their_reason: null,
            },
          ],
          offers: [],
        },
        pdf,
      ),
    ).toString("latin1");
    expect(zip).toContain("sent-by-mistake.csv");
    expect(zip).not.toContain("letters/");
    expect(pdf).not.toHaveBeenCalled();
  });
});
