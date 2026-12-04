/**
 * Slice L2.16 security review fixes, on the server side:
 * - M2: startUpload refuses a token once the person recorded 20 files in 24 hours; a refused
 *   upload is deleted, but never an object a certificate_files row names.
 * - L5: the reminder sentence says how many were held back by the 3-a-day cap.
 * - L3: the digest's subject on a day with only new uploads to check.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  count: 0,
  recorded: null as { id: string } | null,
  removed: [] as string[][],
}));

vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        gt: () => Promise.resolve({ count: state.count, error: null }),
        maybeSingle: () => Promise.resolve({ data: state.recorded, error: null }),
      };
      return chain;
    },
    storage: {
      from: () => ({
        createSignedUploadUrl: async () => ({ data: { token: "t" }, error: null }),
        remove: async (paths: string[]) => {
          state.removed.push(paths);
          return { error: null };
        },
      }),
    },
  }),
}));

import { MutationError } from "@/server/identity/mutate";
import {
  DELETE_UPLOAD_ON,
  deleteRefusedFile,
  remindMessage,
  startUpload,
} from "@/server/people/certificates";
import { certificateDigestSubject } from "@/server/email/templates/certificate-digest";

const WORKER = "11111111-1111-4111-8111-111111111111";

function ctx() {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: { id: WORKER, status: "active" }, error: null }),
  };
  return {
    supabase: { from: () => chain } as never,
    organisationId: "22222222-2222-4222-8222-222222222222",
    userId: "33333333-3333-4333-8333-333333333333",
  };
}

afterEach(() => {
  state.count = 0;
  state.recorded = null;
  state.removed = [];
});

describe("startUpload (security review M2)", () => {
  it("gives a token under the daily cap", async () => {
    state.count = 19;
    const started = await startUpload(ctx(), { workerId: WORKER, fileName: "a.pdf", size: 10 });
    expect(started.token).toBe("t");
  });

  it("refuses once 20 files were recorded in 24 hours", async () => {
    state.count = 20;
    await expect(
      startUpload(ctx(), { workerId: WORKER, fileName: "a.pdf", size: 10 }),
    ).rejects.toBeInstanceOf(MutationError);
  });
});

describe("deleteRefusedFile (security review M2)", () => {
  it("deletes after every refusal the review names", () => {
    expect([...DELETE_UPLOAD_ON].sort()).toEqual(["42501", "MLAR1", "MLCF3", "MLCF7", "MLCF8"]);
  });

  it("deletes an unrecorded upload, never a recorded one", async () => {
    await deleteRefusedFile("o/w/f.pdf");
    expect(state.removed).toEqual([["o/w/f.pdf"]]);
    state.recorded = { id: "f" };
    await deleteRefusedFile("o/w/g.pdf");
    expect(state.removed).toEqual([["o/w/f.pdf"]]);
  });
});

describe("reminders and the digest", () => {
  it("says how many were held back by the 3-a-day cap (L5)", () => {
    expect(remindMessage({ outcomes: [], sent: 3, recent: 0, capped: 1, skipped: 0 })).toBe(
      "Reminded 3 · 1 held back: 3 reminders a person a day",
    );
  });

  it("names new uploads to check on a day with nothing else (L3)", () => {
    expect(certificateDigestSubject(0, 0, 2)).toBe("2 new certificates to check");
    expect(certificateDigestSubject(1, 0, 2)).toBe("1 certificate expiring soon");
  });
});
