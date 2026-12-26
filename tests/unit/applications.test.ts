/** Slice 5.4b, the public application page: the lock, the notice's words and what is asked for. */
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ admin: 0 }));
vi.mock("next/server", () => ({ connection: async () => {}, after: () => {} }));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => {
    calls.admin += 1;
    throw new Error("nothing may be looked up");
  },
}));

import { APPLICANT_NOTICE, applicationSchema } from "@/lib/applications";
import {
  loadPublicOpening,
  networkOf,
  submitApplication,
} from "@/server/people/application-public";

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
      { firstName: "www.example.com" },
      { message: "1234:5678:90" },
      { email: "a@b.c" },
    ]) {
      expect(applicationSchema.safeParse({ ...good, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });
});

it("counts an IPv6 by its /64", () => {
  expect(networkOf("2001:db8:1:2:aaaa::1")).toBe(networkOf("2001:0db8:0001:0002::ffff"));
  expect(networkOf("2001:db8:1:3::1")).not.toBe(networkOf("2001:db8:1:2::1"));
  expect(networkOf("::1")).toBe("0:0:0:0::/64");
  expect(networkOf("::ffff:192.0.2.4")).toBe("192.0.2.4");
  expect(networkOf("192.0.2.4")).toBe("192.0.2.4");
  expect(networkOf("2001:db8:1:2ff::1", 56)).toBe(networkOf("2001:db8:1:200::1", 56));
  expect(networkOf("2001:db8:1:300::1", 56)).not.toBe(networkOf("2001:db8:1:200::1", 56));
});
