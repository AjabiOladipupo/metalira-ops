/**
 * Slice HO.2: an office post change refreshes the post's own office, as the database says,
 * never the office id the form sent (security review note).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import {
  cancelOfficeChangeSpec,
  changeOfficePostSpec,
  closeOfficePostSpec,
  officeOf,
} from "@/server/sites/office-posts";
import type { Database } from "@/types/db";

const FORM_SITE = "00000000-0000-4000-8000-00000000000a";
const POST_SITE = "00000000-0000-4000-8000-00000000000b";
const POST = "00000000-0000-4000-8000-0000000000c1";
const REQ = "00000000-0000-4000-8000-0000000000d1";

function client(result: unknown) {
  return {
    rpc: async () => ({ data: result, error: null }),
  } as unknown as SupabaseClient<Database>;
}

const ctx = (result: unknown) =>
  ({ supabase: client(result), organisationId: "org" }) as unknown as Parameters<
    typeof changeOfficePostSpec.run
  >[0];

describe("officeOf", () => {
  it("reads the office from the database's answer", () => {
    expect(officeOf({ site_id: POST_SITE })).toBe(POST_SITE);
  });

  it("refuses an answer without an office", () => {
    expect(() => officeOf({})).toThrow();
    expect(() => officeOf(null)).toThrow();
  });
});

describe("office post specs", () => {
  it("return the post's office, not the form's", async () => {
    const answer = { post_id: POST, site_id: POST_SITE };
    const change = await changeOfficePostSpec.run({
      ...ctx(answer),
      data: {
        siteId: FORM_SITE,
        postId: POST,
        from: "2026-12-10",
        daysOfWeek: [1, 2, 3, 4, 5],
        startTime: "08:00",
        endTime: "17:00",
        requiredCount: 1,
        note: null,
      },
    } as never);
    expect(change.siteId).toBe(POST_SITE);
    const close = await closeOfficePostSpec.run({
      ...ctx(answer),
      data: { siteId: FORM_SITE, postId: POST, lastDay: "2026-12-10", reason: "Moved" },
    } as never);
    expect(close.siteId).toBe(POST_SITE);
    const cancel = await cancelOfficeChangeSpec.run({
      ...ctx(answer),
      data: { siteId: FORM_SITE, requirementId: REQ, note: null },
    } as never);
    expect(cancel).toEqual({ siteId: POST_SITE, postId: POST });
  });
});
