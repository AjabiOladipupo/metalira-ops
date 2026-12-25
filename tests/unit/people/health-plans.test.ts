/**
 * Slice 3.8: the member number as the app seals it opens in the person's data copy, and only a number
 * of 8 letters and digits or more keeps a tail.
 */
import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { decryptPii } from "@/server/crypto/pii";
import { decryptionContext } from "@/server/data-export/worker-export";
import { enrolmentSpec } from "@/server/people/health-plans";

const ORG = "11111111-1111-4111-8111-111111111111";
const WORKER = "33333333-3333-4333-8333-333333333333";

async function sent(memberNumber: string) {
  const rpc = vi.fn<(name: string, args: Record<string, unknown>) => Promise<{ error: null }>>(
    async () => ({ error: null }),
  );
  await enrolmentSpec.run({
    supabase: { rpc } as never,
    userId: ORG,
    organisationId: ORG,
    role: "hr",
    data: enrolmentSpec.schema.parse({
      workerId: WORKER,
      planId: "44444444-4444-4444-8444-444444444444",
      memberNumber,
      startsOn: "2026-01-01",
    }),
  });
  return rpc.mock.calls[0]![1];
}

describe("health plan member numbers", () => {
  beforeAll(() => {
    vi.stubEnv("PII_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("opens in the person's data copy", async () => {
    const args = await sent("HMO-0012 3456");
    const row = { id: args.p_new_id, worker_id: WORKER };
    const context = decryptionContext("worker_hmo_enrolments", "member_number_enc", row, ORG);
    expect(decryptPii(args.p_number_enc as string, context!)).toBe("HMO-0012 3456");
    expect(args.p_number_last4).toBe("3456");
  });

  it("keeps no tail of a short number", async () => {
    expect((await sent("AB-12345")).p_number_last4).toBeNull();
    expect((await sent("AB123456")).p_number_last4).toBe("3456");
  });
});
