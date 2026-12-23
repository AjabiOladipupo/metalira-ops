import { describe, expect, it } from "vitest";

import { fieldRefusal } from "@/lib/field-refusal";

const refused = {
  ok: false,
  fieldErrors: { count: "How many people: 1 to 200", payWay: "Choose how the client will pay" },
  values: { count: "0" },
};

describe("a refused form's message about one field", () => {
  it("shows while the field holds what was refused, and clears once it is changed", () => {
    expect(fieldRefusal(refused, "count", "0")).toBe("How many people: 1 to 200");
    expect(fieldRefusal(refused, "count", "2")).toBeUndefined();
  });

  it("counts a choice that wasn't made as empty", () => {
    expect(fieldRefusal(refused, "payWay", "")).toBe("Choose how the client will pay");
    expect(fieldRefusal(refused, "payWay", "month")).toBeUndefined();
  });

  it("never shows before a save, after a good one or for another field", () => {
    expect(fieldRefusal(null, "count", "")).toBeUndefined();
    expect(fieldRefusal({ ...refused, ok: true }, "count", "0")).toBeUndefined();
    expect(fieldRefusal(refused, "siteId", "")).toBeUndefined();
  });
});
