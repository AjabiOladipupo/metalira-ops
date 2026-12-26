/** Slice 6.2: what the decision form sends on. */
import { describe, expect, it } from "vitest";

import { decidePurchaseSchema } from "@/server/business/purchases";

const base = { requestId: "0b9a2b0e-6f55-4a53-9b0b-1f2f6c2b7a10", version: "1" };

describe("a purchase decision", () => {
  it("puts a reason on one line and needs 3 characters for a no", () => {
    const no = { ...base, decision: "reject" };
    expect(decidePurchaseSchema.parse({ ...no, why: "Too dear.\r\nAsk again." }).why).toBe(
      "Too dear. Ask again.",
    );
    expect(decidePurchaseSchema.safeParse({ ...no, why: "no" }).success).toBe(false);
    expect(decidePurchaseSchema.safeParse({ ...no, why: "  " }).success).toBe(false);
    expect(decidePurchaseSchema.safeParse({ ...base, decision: "approve", why: "" }).success).toBe(
      true,
    );
  });
});
