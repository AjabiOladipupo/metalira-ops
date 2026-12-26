/** Slice 5.4b, the public application page: the lock, the notice's words and what is asked for. */
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ admin: 0 }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => {
    calls.admin += 1;
    throw new Error("nothing may be looked up");
  },
}));

import { APPLICANT_NOTICE, applicationSchema } from "@/lib/applications";
import { loadPublicOpening, submitApplication } from "@/server/people/application-public";

const CODE = "abcdefghijklmnopqrstuv";
const headers = new Headers();
const form = () => {
  const f = new FormData();
  f.set("firstName", "Zainab");
  f.set("lastName", "Quill");
  f.set("email", "z@example.test");
  f.set("message", "Five years on gates.");
  return f;
};

afterEach(() => vi.unstubAllEnvs());

describe("the lock", () => {
  it.each(["", "true"])(
    "keeps the page shut while the notice is a draft (LEGAL_DOCS_APPROVED=%s)",
    async (value) => {
      vi.stubEnv("LEGAL_DOCS_APPROVED", value);
      expect(await loadPublicOpening(CODE)).toBeNull();
      expect((await submitApplication(CODE, form(), headers)).ok).toBe(false);
      expect(calls.admin).toBe(0);
    },
  );

  it("has no approved version in the database", () => {
    const sql = readFileSync("supabase/migrations/20270118170000_public_applications.sql", "utf8");
    expect(sql).toContain("as $$ select null::text $$;");
    expect(APPLICANT_NOTICE.version.startsWith("0.")).toBe(true);
  });
});

it("shows the words the lawyer is given", () => {
  const doc = readFileSync("docs/legal/applicant-notice.md", "utf8");
  for (const paragraph of APPLICANT_NOTICE.paragraphs) expect(doc).toContain(paragraph);
});

describe("what is asked for", () => {
  const good = {
    firstName: "Zainab",
    lastName: "Quill",
    email: "Z@Example.test",
    phone: "",
    message: "Five years on gates.\r\nNights too.",
  };

  it("is only what is needed to shortlist", () => {
    const parsed = applicationSchema.parse(good);
    expect(Object.keys(parsed).sort()).toEqual(
      ["email", "firstName", "lastName", "message", "phone"].sort(),
    );
    expect(parsed.email).toBe("z@example.test");
    expect(parsed.message).toBe("Five years on gates.\nNights too.");
  });

  it("refuses no contact, long numbers and markup", () => {
    for (const bad of [
      { email: "", phone: "" },
      { message: "My NIN is 12345678901" },
      { message: "<b>hi</b>" },
      { firstName: "" },
    ]) {
      expect(applicationSchema.safeParse({ ...good, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });
});
