import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { refusalText } from "@/lib/refusals";
import {
  MutationError,
  runMutation,
  type MutationContext,
  type MutationSpec,
} from "@/server/identity/mutate";
import type { Database } from "@/types/db";

vi.mock("next/headers", () => ({ cookies: vi.fn(), headers: vi.fn() }));

const context: MutationContext = {
  supabase: {} as unknown as SupabaseClient<Database>,
  userId: "u1",
  organisationId: "o1",
  role: "owner",
};

function specThrowing(error: unknown): MutationSpec<z.ZodObject<Record<string, never>>, void> {
  return {
    schema: z.object({}),
    roles: ["owner"],
    area: null,
    run: async () => {
      throw error;
    },
  };
}

async function refused(error: unknown): Promise<MutationError> {
  try {
    await runMutation(context, specThrowing(error), {});
  } catch (caught) {
    return caught as MutationError;
  }
  throw new Error("expected a refusal");
}

describe("mutate() uses the plain refusal map (slice 11.0)", () => {
  it("says why, who can do it and what to do next for a known database code", async () => {
    const error = await refused({ code: "MLPRE", message: "raw database text" });
    expect(error).toBeInstanceOf(MutationError);
    // The two-person rule is about who may act: it keeps `forbidden`, so a route that answers
    // 403 on `forbidden` still does.
    expect(error.code).toBe("forbidden");
    expect(error.message).toBe(refusalText("MLPRE"));
    expect(error.message).toMatch(/different person|prepared or changed/);
    expect(error.message).not.toMatch(/raw database/);
  });

  it("keeps forbidden for role, area and hold refusals and invalid for the rest", async () => {
    for (const code of ["MLAR1", "MLCR6", "MLCR8", "MLPA1", "MLOS2", "MLBF8"]) {
      const error = await refused({ code });
      expect(error.code, code).toBe("forbidden");
      expect(error.message, code).toBe(refusalText(code));
    }
    for (const code of ["MLINC", "MLBF2", "MLSU9"]) {
      expect((await refused({ code })).code, code).toBe("invalid");
    }
    // A spec's own generic wrapper around a permission refusal keeps the status too.
    const wrapped = await refused(
      new MutationError("failed", "The change was not saved.", {}, { cause: { code: "MLCR6" } }),
    );
    expect(wrapped.code).toBe("forbidden");
  });

  it("finds the code down the cause chain", async () => {
    const error = await refused(new Error("wrapped", { cause: { code: "MLBF8" } }));
    expect(error.message).toBe(refusalText("MLBF8"));
  });

  it("replaces a spec's generic sentence when the cause holds a known code", async () => {
    const error = await refused(
      new MutationError("failed", "The change was not saved.", {}, { cause: { code: "MLINC" } }),
    );
    expect(error.code).toBe("invalid");
    expect(error.message).toBe(refusalText("MLINC"));
  });

  it("keeps a spec's own words", async () => {
    const own = new MutationError("invalid", "Choose a client.", { clientId: "Choose a client." });
    expect(await refused(own)).toBe(own);
  });

  it("keeps the generic sentence for an unknown code or no code", async () => {
    for (const error of [{ code: "MLZZZ" }, { code: "08006" }, new Error("boom")]) {
      const caught = await refused(error);
      expect(caught.code).toBe("failed");
      expect(caught.message).toBe("The change was not saved.");
    }
  });

  it("keeps the database's own sentence for the subscription codes", async () => {
    const caught = await refused({
      code: "MLSU1",
      message: "Paused until the subscription is paid. An owner can pay.",
    });
    expect(caught.code).toBe("forbidden");
    expect(caught.message).toBe("Paused until the subscription is paid. An owner can pay.");
  });
});
