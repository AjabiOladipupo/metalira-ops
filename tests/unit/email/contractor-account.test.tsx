import { render } from "@react-email/render";
import { describe, expect, it } from "vitest";

import {
  ContractorAccountEmail,
  contractorAccountSubject,
} from "@/server/email/templates/contractor-account";

describe("ContractorAccountEmail (slice 3.10)", () => {
  it("names the contractor and the last 4 digits only", async () => {
    const text = await render(
      <ContractorAccountEmail
        event="requested"
        organisationName="Acme"
        contractorName="Ada Obi"
        actorName="Kola Ade"
        last4="6789"
        contractorUrl="https://ops.example.com/app/payroll/contractors/1"
        appUrl="https://ops.example.com"
      />,
      { plainText: true },
    );
    expect(text).toContain("account ending 6789");
    expect(text).toContain("Ada Obi");
    expect(text).not.toMatch(/\d{10}/);
    expect(contractorAccountSubject("approved", "Ada Obi")).toBe(
      "A bank account for Ada Obi was approved",
    );
  });
});
