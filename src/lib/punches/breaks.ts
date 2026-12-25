import { z } from "zod";

/**
 * Slice 3.5: a worker's breaks in the offline queue (kind `break`), sent after the punches they
 * belong to. `answer` is the clock-out question; `start` and `end` are clocked breaks.
 */
export const breakPayloadSchema = z
  .object({ action: z.enum(["start", "end", "answer"]), took: z.boolean().nullable() })
  .refine((v) => (v.action === "answer") === (v.took !== null));

export type BreakPayload = z.output<typeof breakPayloadSchema>;

declare module "@/lib/offline/types" {
  interface QueuePayloads {
    break: BreakPayload;
  }
}

/** What the clock screen reads (public.my_break_state). */
export const breakStateSchema = z.object({
  mode: z.enum(["off", "record", "ask", "auto"]),
  minutes: z.number().int(),
  after_minutes: z.number().int(),
  in_at: z.string().nullable(),
  on_break: z.boolean(),
  answered: z.boolean(),
});

export type BreakState = z.output<typeof breakStateSchema>;

export type BreakErrorCode = "wrong_session" | "signed_out" | "invalid" | "rejected" | "failed";
export type RecordBreakResult = { ok: true } | { ok: false; code: BreakErrorCode };
