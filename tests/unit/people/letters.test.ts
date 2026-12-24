import { describe, expect, it } from "vitest";

import {
  LETTER_OUTLINES,
  TO_WRITE,
  blanksFor,
  figuresIn,
  figuresNotTheirPay,
  letterBlocks,
  lettersWaiting,
} from "@/lib/letters";
import { remindedMessage, saveLetterTemplateSchema, sentMessage } from "@/server/people/letters";

describe("a letter's text (slice 2.2a)", () => {
  it("reads headings, bullets, paragraphs and single new lines, and nothing else", () => {
    expect(
      letterBlocks(
        "Dear Musa,\nWelcome.\n\n# Your job\nGuard\n- Nights\n- Weekends\nThank you <b>**\n#5 gate",
      ),
    ).toEqual([
      { type: "paragraph", text: "Dear Musa,\nWelcome." },
      { type: "heading", text: "Your job" },
      { type: "paragraph", text: "Guard" },
      { type: "bullets", items: ["Nights", "Weekends"] },
      { type: "paragraph", text: "Thank you <b>**\n#5 gate" },
    ]);
  });

  it("loses no word, whatever the text", () => {
    const text = "# A\n\n\n- b\n- c\nd\n#e\n -f\n# \ng";
    const words = letterBlocks(text)
      .flatMap((b) => (b.type === "bullets" ? b.items : [b.text]))
      .join(" ");
    for (const w of ["A", "b", "c", "d", "#e", "f", "g"]) expect(words).toContain(w);
  });

  it("finds amounts, and says which aren't the person's pay rate", () => {
    expect(figuresIn("₦150,000 or NGN 5000, 7,500 naira, 2 days, 2027")).toEqual([
      "150,000",
      "5000",
      "7,500",
    ]);
    expect(figuresNotTheirPay("You get ₦150,000 a month.", "₦150,000 a month")).toEqual([]);
    expect(figuresNotTheirPay("₦160,000, was ₦150,000", "₦150,000 a month")).toEqual(["160,000"]);
    expect(figuresNotTheirPay("₦160,000", null)).toEqual(["160,000"]);
  });
});

describe("outlines", () => {
  it("hold a layout and blanks only: each has a part to write, no amounts, and says nothing about the law", () => {
    for (const o of LETTER_OUTLINES) {
      expect(o.body, o.id).toMatch(TO_WRITE);
      expect(figuresIn(o.body), o.id).toEqual([]);
      expect(o.body, o.id).not.toMatch(/\b(act|law|section|legal|entitled|statut\w+)\b/i);
      expect(o.body, o.id).not.toMatch(/[0-9]/);
      const blanks = [...o.body.matchAll(/\{\{([a-z_]+)\}\}/g)].map((m) => m[1]);
      const known = blanksFor(o.kind).map((b) => b.key as string);
      for (const b of blanks) expect(known, `${o.id}: ${b}`).toContain(b);
      expect(
        saveLetterTemplateSchema.safeParse({
          name: o.name,
          kind: o.kind,
          isPrivate: o.isPrivate,
          isContract: o.contract,
          body: o.body,
        }).success,
      ).toBe(true);
    }
  });
});

describe("words", () => {
  const letter = (id: string, kind: "sign" | "confirm", status: "sent" | "signed" = "sent") => ({
    id,
    kind,
    status,
  });

  it("says what waits, and opens the only one straight away", () => {
    expect(lettersWaiting([letter("a", "sign", "signed")])).toBeNull();
    expect(lettersWaiting([letter("a", "sign")])).toEqual({
      text: "1 letter to sign",
      href: "/m/letters/a",
    });
    expect(lettersWaiting([letter("a", "confirm"), letter("b", "confirm")])).toEqual({
      text: "2 letters to read",
      href: "/m/letters",
    });
    expect(lettersWaiting([letter("a", "sign"), letter("b", "confirm")])?.text).toBe(
      "1 letter to sign, 1 to read",
    );
  });

  it("says who got a letter and who was left out", () => {
    const none = { own: 0, left: 0, waiting: 0, has: 0, missing: 0 };
    expect(sentMessage({ ...none, sent: 1 })).toBe("Sent to 1 person.");
    expect(sentMessage({ ...none, sent: 38, waiting: 1, has: 1, missing: 1, own: 1 })).toBe(
      "Sent to 38 people. 2 people have it already. 1 person left out: a detail is missing. You are left out: somebody else sends you yours.",
    );
    expect(remindedMessage({ sent: [1, 2], skipped: 1 })).toBe(
      "Reminded 2 people. 1 person was told in the last 3 days, or answered already.",
    );
  });
});
