import { describe, expect, it } from "vitest";

import { describeRow, nameKey, valueText, type HistoryRow } from "@/lib/change-history/describe";
import { parseHistoryFilters, historyHref } from "@/lib/change-history/filters";
import { plainSay, sayWith } from "@/lib/words";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const names = new Map([
  [nameKey("user", id(1)), "Amina Yusuf"],
  [nameKey("worker", id(2)), "Musa Bello"],
  [nameKey("department", id(3)), "Night"],
  [nameKey("department", id(4)), "Day"],
  [nameKey("client", id(5)), "Harbour Freight"],
]);
const ctx = { names, say: plainSay, zone: "Africa/Lagos" };
const row = (over: Partial<HistoryRow>): HistoryRow => ({
  id: id(9),
  at: "2027-01-03T09:14:00.000001+00:00",
  actorId: id(1),
  channel: "web",
  action: "workers.update",
  entity: "workers",
  entityId: id(2),
  before: {},
  after: {},
  reason: null,
  ...over,
});

describe("one line of the change history", () => {
  it("says one change in a sentence", () => {
    const line = describeRow(
      row({ before: { department_id: id(3) }, after: { department_id: id(4) } }),
      ctx,
    );
    expect(`${line.who} ${line.did}`).toBe(
      "Amina Yusuf changed Musa Bello's department from Night to Day",
    );
    expect(line.details).toEqual([]);
    expect(line.about).toEqual([{ label: "Person", name: "Musa Bello", workerId: id(2) }]);
    // Where the sentence names them, for the page's link.
    expect(line.did.slice(line.person!.from, line.person!.to)).toBe("Musa Bello");
    expect(line.person!.workerId).toBe(id(2));
  });

  it("names a private field, never its value", () => {
    const line = describeRow(
      row({
        before: { phone: "0801 111 2222", next_of_kin_name: "Ada", annual_rent_declared_kobo: 5 },
        after: { phone: "0803 333 4444", next_of_kin_name: "Uche", annual_rent_declared_kobo: 9 },
      }),
      ctx,
    );
    expect(line.did).toBe("changed Musa Bello's record");
    expect(line.details).toEqual([
      { label: "Phone", text: "changed" },
      { label: "Next of kin", text: "changed" },
      { label: "Rent declared", text: "changed" },
    ]);
    expect(JSON.stringify(line)).not.toMatch(/0801|0803|Ada|Uche/);
  });

  it("counts a field nobody named as other details, and never prints its name or value", () => {
    const line = describeRow(
      row({ before: { secret_salary_kobo: 1 }, after: { secret_salary_kobo: 999 } }),
      ctx,
    );
    expect(line.details).toEqual([{ label: "Other details", text: "changed" }]);
    expect(JSON.stringify(line)).not.toMatch(/salary|999/);
  });

  it("shows a table with no words as changed, with nothing from it but who, when and the reason", () => {
    const line = describeRow(
      row({
        action: "brand_new.insert",
        entity: "brand_new",
        after: { note: "Private", worker_id: id(2) },
      }),
      ctx,
    );
    expect(line.did).toBe("added a record");
    expect(line.details).toEqual([{ label: "Details", text: "changed" }]);
    expect(JSON.stringify(line)).not.toMatch(/Private|brand_new|note/);
  });

  it("shows an event's listed fields only", () => {
    const line = describeRow(
      row({
        action: "payroll.run_approved",
        entity: "payroll_runs",
        after: { worker_count: 12, net_kobo: 123456700, check_id: id(8), inputs_sha256: "abc" },
      }),
      ctx,
    );
    expect(line.did).toBe("approved a payroll run");
    expect(line.details).toEqual([
      { label: "People", text: "12" },
      { label: "Take-home pay", text: "₦1,234,567.00" },
    ]);
  });

  it("lists what an added row had, and says nothing of the private rest", () => {
    const line = describeRow(
      row({
        action: "clients.insert",
        entity: "clients",
        entityId: id(5),
        after: { name: "Harbour Freight", status: "active", tin: "123", billing_address: "1 Road" },
      }),
      ctx,
    );
    expect(line.did).toBe("added a client");
    expect(line.about).toEqual([{ label: "Client", name: "Harbour Freight" }]);
    // Its name is already said.
    expect(line.details).toEqual([{ label: "Status", text: "active" }]);
  });

  it("tells an event the app writes about somebody else by its sentence alone: a session could write it by hand", () => {
    const line = describeRow(
      row({
        action: "people.employment_ended",
        after: { end_date: "2027-01-02", worker_id: id(2) },
        reason: "Musa took the money",
      }),
      ctx,
    );
    expect(line).toMatchObject({
      did: "ended someone's employment",
      about: [],
      details: [],
      reason: null,
    });
    // Their own act is told in full: it can only be about them.
    expect(
      describeRow(row({ action: "pii.reveal", after: { field: "nin" }, reason: "Tax form" }), ctx),
    ).toMatchObject({
      about: [{ name: "Musa Bello" }],
      details: [{ label: "Shown", text: "NIN" }],
      reason: "Tax form",
    });
  });

  it("tells staff documents and own fields in plain words, never an answer", () => {
    const more = new Map([...names, [nameKey("documentType", id(7)), "Reference letter"]]);
    const added = describeRow(
      row({
        action: "worker_document.added",
        entity: "worker_documents",
        entityId: id(8),
        before: null,
        after: {
          worker_id: id(2),
          document_type_id: id(7),
          restricted: false,
          status: "active",
          expires_on: "2027-06-30",
        },
      }),
      { ...ctx, names: more },
    );
    expect(added).toMatchObject({
      did: "added a staff document",
      about: [{ name: "Musa Bello", workerId: id(2) }],
      details: [
        { label: "Document", text: "Reference letter" },
        { label: "Expires", text: "30 Jun 2027" },
      ],
    });
    expect(
      describeRow(
        row({
          action: "person_fields.filled_in",
          before: null,
          after: { people: 1, changes: 2, fields: ["Uniform size", "Boot size"] },
        }),
        ctx,
      ),
    ).toMatchObject({
      did: "filled in the company's own fields",
      about: [{ name: "Musa Bello" }],
      details: [
        { label: "Fields", text: "Uniform size, Boot size" },
        { label: "People", text: "1" },
      ],
    });
    const hidden = describeRow(
      row({
        action: "person_fields.hr_only_filled_in",
        entity: "person_field_values",
        entityId: null,
        before: null,
        after: null,
      }),
      ctx,
    );
    expect(hidden).toMatchObject({
      did: "filled in a field that only HR sees",
      about: [],
      details: [],
      reason: null,
    });
  });

  it("lets no free text through an event about one's own act, which anybody could type", () => {
    const forged = {
      name: "Musa took 50,000",
      field: "took 50000 from the till",
      report: "musa took money",
      month: "Musa stole it",
      count: "a lot",
      note: "thief",
    };
    for (const action of [
      "data_export.worker_finished",
      "people.exported",
      "report.downloaded",
      "clients.exported",
    ]) {
      for (const entity of ["workers", "clients", "departments"]) {
        const line = describeRow(
          row({
            action,
            entity,
            entityId: entity === "workers" ? id(2) : null,
            after: forged,
            reason: "Took 50,000 from the till",
          }),
          ctx,
        );
        expect(line.reason, action).toBeNull();
        expect(JSON.stringify(line), action).not.toMatch(/50|took|stole|thief|lot/i);
      }
    }
    // Looking at a personal number keeps its reason, and only a number it knows.
    expect(describeRow(row({ action: "pii.reveal", after: forged }), ctx).details).toEqual([]);
    expect(
      describeRow(
        row({
          action: "report.downloaded",
          entity: "clients",
          entityId: id(5),
          after: { report: "service_report", month: "2027-01" },
        }),
        ctx,
      ).details,
    ).toEqual([
      { label: "Report", text: "client service report" },
      { label: "Month", text: "Jan 2027" },
    ]);
  });

  it("says nothing of an event nobody listed, whatever table and values it names", () => {
    const line = describeRow(
      row({
        action: "team.note",
        entity: "pay_rates",
        entityId: null,
        before: { worker_id: id(2), basic_kobo: 100 },
        after: { worker_id: id(2), basic_kobo: 99900 },
        reason: "Musa is a thief",
      }),
      ctx,
    );
    expect(line).toMatchObject({
      who: "Amina Yusuf",
      did: "wrote a line the app has no words for",
      about: [],
      details: [{ label: "Details", text: "changed" }],
      reason: null,
    });
    expect(JSON.stringify(line)).not.toMatch(/Musa|999|team/);
  });

  it("names Lira, Metalira support, the app and people it can't name", () => {
    expect(describeRow(row({ channel: "lira" }), ctx)).toMatchObject({
      who: "Amina Yusuf",
      via: "with Lira",
    });
    expect(describeRow(row({ channel: "metalira_support", actorId: null }), ctx).who).toBe(
      "Metalira support",
    );
    expect(describeRow(row({ channel: "system", actorId: null }), ctx).who).toBe("The app");
    expect(describeRow(row({ actorId: id(77) }), ctx).who).toBe("Someone no longer in the app");
  });

  it("follows the company's own words", () => {
    const say = sayWith({ place: "outlet", people: "staff", clientSites: false });
    const line = describeRow(
      row({
        action: "sites.insert",
        entity: "sites",
        entityId: id(6),
        after: { kind: "office", name: "Ikeja {site}" },
      }),
      { ...ctx, say },
    );
    expect(line.did).toBe("added an outlet");
    // A name is never read as a template.
    expect(line.about[0]).toEqual({ label: "Name", name: "Ikeja {site}" });
  });

  it("falls back to changed when a value isn't the shape its field holds", () => {
    expect(valueText("naira", { a: 1 }, names, "Africa/Lagos")).toBeNull();
    expect(valueText("choice", "<b>x</b>", names, "Africa/Lagos")).toBeNull();
    expect(valueText("date", "yesterday", names, "Africa/Lagos")).toBeNull();
    expect(valueText("department", id(50), names, "Africa/Lagos")).toBe("not shown");
    expect(valueText("time", "2027-01-03T23:30:00Z", names, "Africa/Lagos")).toBe(
      "4 Jan 2027, 00:30",
    );
  });
});

describe("the filters in the address", () => {
  const today = "2027-01-10";
  it("start at the last 90 days", () => {
    expect(parseHistoryFilters({}, today)).toMatchObject({
      from: "2026-10-13",
      to: today,
      person: null,
      by: null,
      kind: null,
      all: false,
      before: null,
    });
  });

  it("ignore what doesn't fit, turn dates round and keep to 12 months", () => {
    expect(
      parseHistoryFilters(
        { kind: "constructor", by: "x", person: "1", before: "x", from: "2027-02-31" },
        today,
      ),
    ).toEqual(parseHistoryFilters({}, today));
    expect(parseHistoryFilters({ from: "2026-05-02", to: "2026-05-01" }, today)).toMatchObject({
      from: "2026-05-01",
      to: "2026-05-02",
    });
    expect(parseHistoryFilters({ from: "2020-01-01", to: "2026-01-01" }, today).from).toBe(
      "2025-01-01",
    );
  });

  it("come back from their own address, the cursor to the microsecond", () => {
    const filters = {
      ...parseHistoryFilters({ kind: "clients", by: "lira", person: id(2), all: "1" }, today),
      before: { at: "2027-01-03T09:14:00.123456+00:00", id: id(9) },
    };
    const query = Object.fromEntries(new URL(historyHref(filters), "https://x.test").searchParams);
    expect(parseHistoryFilters(query, today)).toEqual(filters);
  });
});
