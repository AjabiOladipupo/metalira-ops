/** Slice 4.3b: the recipient check before an email goes out. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { emailClosedTo } from "@/server/email/branch-closed";

const rpc = vi.fn();
vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: () => ({ rpc }) }));

beforeEach(() => rpc.mockReset());

describe("emailClosedTo", () => {
  it("follows the database's answer", async () => {
    rpc.mockResolvedValueOnce({ data: true, error: null });
    await expect(emailClosedTo("a@example.test")).resolves.toBe(true);
    rpc.mockResolvedValueOnce({ data: false, error: null });
    await expect(emailClosedTo("a@example.test")).resolves.toBe(false);
  });

  it("treats a missing function as not closed: the app can deploy before the migration", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    await expect(emailClosedTo("a@example.test")).resolves.toBe(false);
  });

  it("fails closed on any other error", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "57014", message: "timeout" } });
    await expect(emailClosedTo("a@example.test")).rejects.toThrow("Could not check the recipient");
  });
});
