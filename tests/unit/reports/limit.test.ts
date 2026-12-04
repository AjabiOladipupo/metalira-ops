/**
 * Slice L2.12, security review L2: the per-person download limit. The count lives in the
 * database (`report_download_allowed`, checked in tests/rls/reports.test.ts); here, the server
 * side: allowed goes on, refused throws `ReportLimitError` (the route answers 429 with a clear
 * message), a non-member is forbidden, and any other failure is an error, never a pass.
 */
import { describe, expect, it } from "vitest";

import { MutationError } from "@/server/identity/mutate";
import {
  REPORT_LIMIT_MESSAGE,
  ReportLimitError,
  takeReportDownload,
} from "@/server/reports/limit";

const ORG = "00000000-0000-4000-8000-0000000000aa";

function client(result: { data: unknown; error: { code: string } | null }) {
  const calls: { fn: string; args: unknown }[] = [];
  return {
    calls,
    supabase: {
      rpc: async (fn: string, args: unknown) => {
        calls.push({ fn, args });
        return result;
      },
    } as never,
  };
}

describe("takeReportDownload", () => {
  it("asks the database for this person and company, and goes on when allowed", async () => {
    const c = client({ data: true, error: null });
    await expect(takeReportDownload(c.supabase, ORG)).resolves.toBeUndefined();
    expect(c.calls).toEqual([
      { fn: "report_download_allowed", args: { p_organisation_id: ORG } },
    ]);
  });

  it("refuses over the limit with a clear message", async () => {
    const out = takeReportDownload(client({ data: false, error: null }).supabase, ORG);
    await expect(out).rejects.toBeInstanceOf(ReportLimitError);
    await expect(
      takeReportDownload(client({ data: false, error: null }).supabase, ORG),
    ).rejects.toThrow(REPORT_LIMIT_MESSAGE);
    expect(REPORT_LIMIT_MESSAGE).toContain("5 a minute and 30 an hour");
  });

  it("forbids a non-member and fails closed on any other error", async () => {
    await expect(
      takeReportDownload(client({ data: null, error: { code: "42501" } }).supabase, ORG),
    ).rejects.toMatchObject({ code: "forbidden" });
    const other = takeReportDownload(client({ data: null, error: { code: "XX000" } }).supabase, ORG);
    await expect(other).rejects.toThrow(/download limit/);
    await expect(
      takeReportDownload(client({ data: null, error: { code: "XX000" } }).supabase, ORG),
    ).rejects.not.toBeInstanceOf(MutationError);
  });
});
