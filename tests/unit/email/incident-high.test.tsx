import { describe, expect, it } from "vitest";

import { renderEmail } from "@/server/email/render";
import { IncidentHighEmail, incidentHighSubject } from "@/server/email/templates/incident-high";

const APP_URL = "https://ops.metaliratech.com";
const EMOJI = /\p{Extended_Pictographic}/u;

describe("IncidentHighEmail (slice L2.17)", () => {
  const element = (
    <IncidentHighEmail
      organisationName="Coastline Facility Services"
      siteName="Apapa Warehouse 3"
      kindName="Security"
      when="3 Dec 2026, 23:40"
      incidentUrl={`${APP_URL}/app/incidents/abc`}
      appUrl={APP_URL}
    />
  );

  it("names the site, kind and time, and links to the incident", async () => {
    const { html, text } = await renderEmail(element);
    expect(text).toContain(
      "A high-severity security incident was logged at Apapa Warehouse 3, 3 Dec 2026, 23:40.",
    );
    expect(html).toContain(`href="${APP_URL}/app/incidents/abc"`);
  });

  it("never carries the report's words or who reported it", async () => {
    const { text } = await renderEmail(element);
    // The template takes no title, description or reporter at all.
    expect(Object.keys(element.props).sort()).toEqual(
      ["appUrl", "incidentUrl", "kindName", "organisationName", "siteName", "when"].sort(),
    );
    expect(text).not.toMatch(EMOJI);
  });

  it("has a plain subject and words for a missing site", async () => {
    expect(incidentHighSubject("Apapa Warehouse 3")).toBe(
      "High-severity incident at Apapa Warehouse 3",
    );
    expect(incidentHighSubject(null)).toBe("High-severity incident");
    const { text } = await renderEmail(
      <IncidentHighEmail
        organisationName={null}
        siteName={null}
        kindName={null}
        when="3 Dec 2026, 23:40"
        incidentUrl={`${APP_URL}/app/incidents/abc`}
        appUrl={APP_URL}
      />,
    );
    expect(text).toContain("A high-severity incident was logged at one of your sites");
  });
});
