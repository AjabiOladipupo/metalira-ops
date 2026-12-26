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

  it("asks about the sending company only, when there is one", async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    await emailClosedTo("a@example.test", "org-1");
    expect(rpc).toHaveBeenLastCalledWith("email_closed_to", {
      p_email: "a@example.test",
      p_organisation_id: "org-1",
    });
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
