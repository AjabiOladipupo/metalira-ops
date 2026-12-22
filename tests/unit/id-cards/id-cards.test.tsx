/**
 * Employee ID cards (docs/ID_CARDS.md): the code and its squares, long names that must stay on the
 * card, the notice's words, what the two sides show, and the public check's answers.
 */
import { randomUUID } from "node:crypto";

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IdCardBack, IdCardFront } from "@/components/id-card";
import { ID_CARD_NOTICE } from "@/lib/id-card-notice";
import { CARD_CODE, cardFits, fitText, type IdCardFace } from "@/lib/id-cards";
import { scrubText } from "@/lib/observability/scrub";
import { PROFILE_PHOTO_NOTICE } from "@/lib/profile-photo-notice";

import { pathSquares, readQr } from "../../helpers/qr";

const rpc = vi.fn();
const download = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({ rpc, storage: { from: () => ({ download }) } }),
}));

const { cardCheckUrl, cardCode, codeHash, codeSquares, issuedCode } =
  await import("@/server/people/id-card-code");
const { checkIdCard } = await import("@/server/people/id-card-check");

beforeEach(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rpc.mockReset();
  download.mockReset();
});

describe("the code", () => {
  it("is 26 letters and digits, the same each time and never the card's id", () => {
    const id = randomUUID();
    const code = cardCode(id);
    expect(code).toMatch(CARD_CODE);
    expect(cardCode(id.toUpperCase())).toBe(code);
    expect(cardCode(randomUUID())).not.toBe(code);
    const all = new Set(Array.from({ length: 500 }, () => cardCode(randomUUID())));
    expect(all.size).toBe(500);
    expect(new Set([...all].join("")).size).toBe(32);
  });

  it("is only drawn again when it is still the one that was issued", () => {
    const id = randomUUID();
    const card = {
      id,
      code_key_version: 1,
      code_hash: `\\x${codeHash(cardCode(id)).toString("hex")}`,
    };
    expect(issuedCode(card)).toBe(cardCode(id));
    vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 8).toString("base64"));
    expect(issuedCode(card)).toBeNull();
    expect(issuedCode({ ...card, code_hash: null })).toBeNull();
  });

  it("opens the one address set for every card, and reads back as it", () => {
    const code = cardCode(randomUUID());
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    vi.stubEnv("ID_CARD_CHECK_URL", "");
    expect(cardCheckUrl(code)).toBe(`https://ops.metaliratech.com/id/${code}`);
    for (const bad of [
      "http://cards.example.com",
      "https://cards.example.com/x?y",
      "javascript:1",
    ]) {
      vi.stubEnv("ID_CARD_CHECK_URL", bad);
      expect(cardCheckUrl(code)).toBe(`https://ops.metaliratech.com/id/${code}`);
    }
    vi.stubEnv("ID_CARD_CHECK_URL", "https://cards.example.com/");
    expect(cardCheckUrl(code)).toBe(`https://cards.example.com/id/${code}`);
    vi.stubEnv("ID_CARD_CHECK_URL", "");
    const drawn = codeSquares(code);
    expect(drawn).toMatchObject({ size: 33, host: "ops.metaliratech.com" });
    expect(readQr(pathSquares(drawn.path, 33), 33)).toBe(cardCheckUrl(code));
    // And with a longer address, for every length in between.
    for (const host of ["a.ng", "cards.example.com", "a-much-longer-name.cards.example.com"]) {
      vi.stubEnv("ID_CARD_CHECK_URL", `https://${host}`);
      const other = codeSquares(code);
      expect(readQr(pathSquares(other.path, other.size), other.size)).toBe(
        `https://${host}/id/${code}`,
      );
    }
  });

  it("is taken out of error reports", () => {
    const code = cardCode(randomUUID());
    const said = scrubText(`GET https://ops.metaliratech.com/id/${code}?a=1 failed`);
    expect(said).not.toContain(code);
    expect(said).toContain("/id/");
  });
});

describe("text that must stay on the card", () => {
  it("takes the largest size that fits, and wraps between words", () => {
    const sizes = [
      { size: 30, lines: 1 },
      { size: 20, lines: 2 },
      { size: 10, lines: 3 },
    ];
    expect(fitText("Ada Obi", 300, sizes)).toEqual(sizes[0]);
    expect(fitText("Oluwaseun Adebayo-Williams", 300, sizes)).toEqual(sizes[1]);
    expect(fitText("x".repeat(400), 300, sizes)).toEqual(sizes[2]);
    expect(fitText("", 300, sizes)).toEqual(sizes[0]);
  });

  it("keeps the design's sizes for ordinary names", () => {
    expect(cardFits.name("Ngozi Okafor").size).toBe(31);
    expect(cardFits.staffId("EMP-0042").size).toBe(20);
    expect(cardFits.name("Oluwafunmilayo Chukwuemeka-Adebayo").lines).toBe(2);
  });
});

const face: IdCardFace = {
  companyName: "Zenith & Sons Guarding",
  logo: null,
  main: "#0A0A0A",
  ink: "#FFFFFF",
  photo: "data:image/png;base64,AAAA",
  fullName: "Ngozi Okafor",
  jobTitle: "Security guard",
  department: "Operations",
  staffId: "EMP-0042",
  issued: "22 Dec 2026",
  validUntil: "21 Dec 2027",
  address: "12 Creek Road, Apapa, Lagos",
  phone: "0201 555 0100",
  code: { size: 21, path: "M0 0h1v1h-1z", host: "ops.metaliratech.com" },
};

describe("the two sides", () => {
  const front = renderToStaticMarkup(<IdCardFront face={face} />);
  const back = renderToStaticMarkup(<IdCardBack face={face} />);

  it("show what the owner agreed", () => {
    for (const text of [
      "Zenith &amp; Sons Guarding",
      "Ngozi Okafor",
      "Security guard",
      "EMP-0042",
      "Operations",
    ]) {
      expect(front).toContain(text);
    }
    for (const text of [
      "22 Dec 2026",
      "21 Dec 2027",
      "12 Creek Road",
      "0201 555 0100",
      "Opens ops.metaliratech.com",
    ]) {
      expect(back).toContain(text);
    }
  });

  it("say what the notice says they show, and nothing the notice promises they don't", () => {
    const words = ID_CARD_NOTICE.points.join(" ");
    for (const shown of ["picture", "name", "job title", "department", "staff ID", "company"]) {
      expect(words).toContain(shown);
    }
    expect(words).toContain("HR can take a picture of you for the card only");
    expect(words).not.toMatch(/consent|agree/i);
    expect(PROFILE_PHOTO_NOTICE.points.join(" ")).toContain("ID card");
  });
});

describe("the public check", () => {
  const code = "a".repeat(26);
  const row = {
    state: "valid",
    organisation_name: "Zenith Guarding",
    organisation_phone: null,
    organisation_logo_path: null,
    full_name: "Ngozi Okafor",
    job_title: "Security guard",
    staff_id: "EMP-0042",
    valid_until: "2027-12-21",
    photo_path: "org/card.jpg",
    timezone: "Africa/Lagos",
  };

  it("never asks the database about something that can't be a code", async () => {
    for (const bad of [
      "",
      "A".repeat(26),
      "a".repeat(25),
      "a".repeat(27),
      "1".repeat(26),
      null,
      ["a"],
    ]) {
      expect(await checkIdCard(bad, "203.0.113.9")).toEqual({ state: "invalid" });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("sends a hash of the code and of the address, never either", async () => {
    rpc.mockResolvedValue({ data: [{ ...row, state: "invalid" }], error: null });
    expect(await checkIdCard(code, "203.0.113.9")).toEqual({ state: "invalid" });
    const sent = JSON.stringify(rpc.mock.calls);
    expect(sent).not.toContain(code);
    expect(sent).not.toContain("203.0.113.9");
  });

  it("says it couldn't check, never valid or not valid, when something fails", async () => {
    const unavailable = { state: "unavailable" };
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValue({ data: [{ ...row, state: "limited" }], error: null });
    expect(await checkIdCard(code, "203.0.113.9")).toEqual(unavailable);
    rpc.mockResolvedValue({ data: null, error: { code: "57014" } });
    expect(await checkIdCard(code, "203.0.113.9")).toEqual(unavailable);
    // Without the picture nobody can match the face.
    rpc.mockResolvedValue({ data: [row], error: null });
    download.mockResolvedValue({ data: null, error: { message: "missing" } });
    expect(await checkIdCard(code, "203.0.113.9")).toEqual(unavailable);
    vi.stubEnv("VERCEL", "1");
    expect(await checkIdCard(code, null)).toEqual(unavailable);
  });

  it("sends the picture inside the page, never its path", async () => {
    rpc.mockResolvedValue({ data: [row], error: null });
    download.mockResolvedValue({ data: new Blob([Buffer.from([0xff, 0xd8, 0xff])]), error: null });
    const answer = await checkIdCard(code, "203.0.113.9");
    expect(answer).toMatchObject({
      state: "valid",
      name: "Ngozi Okafor",
      photo: "data:image/jpeg;base64,/9j/",
      validUntil: "21 Dec 2027",
    });
    expect(JSON.stringify(answer)).not.toContain("card.jpg");
  });
});
