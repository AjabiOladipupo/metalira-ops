import { createHash } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import { letterBlocks, SENDER_SENT_INVITE } from "@/lib/letters";
import { DOCUMENT_STYLES } from "@/lib/pdf-theme";
import {
  fingerprintGroups,
  renderLetterPdf,
  type LetterForPdf,
  type SignatureForPdf,
} from "@/server/people/letter-pdf";

import { pdfPages } from "../pdf/extract";

const letter: LetterForPdf = {
  name: "Employment contract",
  kind: "sign",
  body: `Dear Chídì Ọkẹ́kẹ́,\n\n# Your pay\nYour pay is ₦150,000 a month.\n- Paid on the 25th\n- By transfer\n\n${"A long line about the work. ".repeat(260)}`,
  companyName: "Letters Org Ltd",
  companyAddress: "1 Main Road, Lagos",
  personName: "Chídì Ọkẹ́kẹ́",
  staffId: "LT-00002",
  signerName: "Ada Owner",
  signerRole: "Owner",
  signerEmail: "ada@example.test",
  sentAt: "2026-12-24T09:00:00Z",
  logoPng: null,
  documentStyle: null,
};
const signature: SignatureForPdf = {
  typedName: "Chidi Okeke",
  statement: "I agree to this letter",
  at: "2026-12-25T10:30:00Z",
  checkedWith: "pin",
  pdfSha256: "ab".repeat(32),
  bodySha256: "cd".repeat(32),
  pinSetAt: "2026-11-01T08:00:00Z",
  inviteSentAt: "2026-10-31T08:00:00Z",
  inviteSentBy: "Amina Bello",
  inviteBySender: false,
};
const flat = (s: string) => s.replace(/\s+/g, "");

describe("a letter's PDF (slice 2.2a)", () => {
  let read: string[];
  let signed: string[];
  beforeAll(async () => {
    read = await pdfPages(await renderLetterPdf(letter));
    signed = await pdfPages(await renderLetterPdf(letter, signature));
  }, 60_000);

  it("holds every word of the letter, in order, and who signs for the company", () => {
    const all = flat(read.map((p) => p.replace(/Letters Org Ltd · .*$/s, "")).join(" "));
    let from = 0;
    for (const b of letterBlocks(letter.body)) {
      for (const text of b.type === "bullets" ? b.items : [b.text]) {
        const start = flat(text).slice(0, 60);
        const at = all.indexOf(start, from);
        expect(at, text.slice(0, 40)).toBeGreaterThanOrEqual(from);
        from = at + 1;
      }
    }
    expect(all.split("Alonglineaboutthework.").length - 1).toBe(260);
    expect(all).toContain(flat("Signed for the company by Ada Owner, Owner"));
  });

  it("the signed copy has the same pages and one more, with the facts", () => {
    expect(signed).toHaveLength(read.length + 1);
    const noCount = (p: string) => flat(p).replace(/Page\d+of\d+/g, "");
    expect(signed.slice(0, -1).map(noCount)).toEqual(read.map(noCount));
    const facts = flat(signed.at(-1)!);
    for (const f of [
      "Signed electronically",
      "Chidi Okeke",
      "LT-00002",
      "I agree to this letter",
      "typed their PIN again",
      "ada@example.test",
      "Sent by Amina Bello",
      fingerprintGroups(signature.pdfSha256),
      fingerprintGroups(signature.bodySha256),
    ]) {
      expect(facts, f).toContain(flat(f));
    }
    expect(facts).not.toContain(flat(SENDER_SENT_INVITE));
    // The login behind the sender's name is on the page of facts only.
    expect(flat(read.join(""))).not.toContain("ada@example.test");
  });

  it("says so when whoever sent the letter also sent the invite the PIN was set from", async () => {
    const pages = await pdfPages(
      await renderLetterPdf(letter, { ...signature, inviteBySender: true }),
    );
    expect(flat(pages.at(-1)!)).toContain(flat(SENDER_SENT_INVITE));
  });

  it("one to read never speaks of a signature", async () => {
    const pages = await pdfPages(
      await renderLetterPdf({ ...letter, kind: "confirm", body: "Rules" }),
    );
    expect(pages.join(" ")).toContain("Sent for the company by");
    expect(pages.join(" ")).not.toMatch(/sign/i);
  });

  it("renders in each of the company's styles with the same words", async () => {
    const texts = [];
    for (const style of DOCUMENT_STYLES) {
      const pages = await pdfPages(
        await renderLetterPdf({
          ...letter,
          body: "Short text.",
          documentStyle: { style, main: "#0A0A0A", accent: "#6D4CFF", soft: "#F4F4F5" },
        }),
      );
      texts.push(flat(pages.join("")));
    }
    expect(texts[0]).toContain("Shorttext.");
    for (const t of texts) expect([...t].sort().join("")).toBe([...texts[0]!].sort().join(""));
  }, 60_000);

  it("a fingerprint changes with one character", () => {
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    expect(sha("₦150,000")).not.toBe(sha("₦150,001"));
  });
});
