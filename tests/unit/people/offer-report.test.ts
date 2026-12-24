import { render } from "@react-email/render";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { OfferLinkEmail } from "@/server/email/templates/offer-link";
import { offerReportEmail } from "@/server/people/offer-report";

const props = {
  organisationName: "Palmgrove Foods",
  senderName: "Test Owner",
  email: "new.person@example.test",
  url: "https://example.test/letter/x.y",
  expiresAt: "2027-01-07T12:00:00Z",
  appUrl: "https://example.test",
};

describe("where to report a fake offer", () => {
  it("takes an address, and nothing else", () => {
    expect(offerReportEmail(" report@example.test ")).toBe("report@example.test");
    for (const bad of [undefined, "", "not an address", "a@b", "<x@y.z>", "a@b.c d"]) {
      expect(offerReportEmail(bad)).toBeUndefined();
    }
  });

  it("is in the offer's email when set, and left out when not", async () => {
    const withIt = await render(
      createElement(OfferLinkEmail, { ...props, reportEmail: "report@example.test" }),
      { plainText: true },
    );
    expect(withIt).toContain("report@example.test");
    const without = await render(createElement(OfferLinkEmail, props), { plainText: true });
    expect(without).not.toContain("Think this is fake");
  });
});
