/**
 * Slice PR.1 review L3: acknowledging in chunks of 500. When a later chunk is refused, the
 * message says how many were acknowledged before the refusal (they stand); a refused first chunk
 * shows the database's own reason.
 */
import { describe, expect, it } from "vitest";

import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { acknowledgeSpec, partialAcknowledgementMessage } from "@/server/payroll/runs";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const RUN = "00000000-0000-4000-8000-0000000000b1";
const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);

/** A client whose `rpc` answers each call in turn from `answers`, recording the ids sent. */
function fakeClient(answers: { data?: number; error?: { code: string; message: string } }[]) {
  const sent: string[][] = [];
  const client = {
    rpc: async (_fn: string, args: { p_anomaly_ids: string[] }) => {
      sent.push(args.p_anomaly_ids);
      const a = answers[sent.length - 1] ?? { data: 0 };
      return { data: a.error ? null : (a.data ?? 0), error: a.error ?? null };
    },
  };
  return { client, sent };
}

function run(client: unknown, anomalyIds: string[]) {
  return acknowledgeSpec.run({
    supabase: client,
    organisationId: ORG,
    data: { runId: RUN, anomalyIds },
  } as unknown as MutationContext & { data: { runId: string; anomalyIds: string[] } });
}

describe("acknowledging in chunks", () => {
  it("sends 500 a call and adds up what each acknowledged", async () => {
    const { client, sent } = fakeClient([{ data: 500 }, { data: 500 }, { data: 3 }]);
    expect(await run(client, ids(1003))).toBe(1003);
    expect(sent.map((s) => s.length)).toEqual([500, 500, 3]);
  });

  it("says how many were acknowledged when a later chunk is refused", async () => {
    const { client, sent } = fakeClient([
      { data: 500 },
      { error: { code: "MLPRB", message: "A blocking anomaly is fixed, not acknowledged." } },
    ]);
    const out = run(client, ids(800));
    await expect(out).rejects.toBeInstanceOf(MutationError);
    await expect(out).rejects.toThrow(
      "500 were marked as checked before this stopped. The rest weren't saved: A problem under Must fix is fixed, not marked as checked.",
    );
    expect(sent).toHaveLength(2);
  });

  it("shows the database's reason when the first chunk is refused", async () => {
    const { client } = fakeClient([
      { error: { code: "MLPRB", message: "A blocking anomaly is fixed, not acknowledged." } },
    ]);
    await expect(run(client, ids(2))).rejects.toThrow(
      "A problem under Must fix is fixed, not marked as checked.",
    );
  });

  it("words an unknown refusal plainly", () => {
    expect(partialAcknowledgementMessage(1, { code: "XX000", message: "boom" })).toBe(
      "1 was marked as checked before this stopped. The rest weren't saved. Reload the page and try again.",
    );
  });
});
