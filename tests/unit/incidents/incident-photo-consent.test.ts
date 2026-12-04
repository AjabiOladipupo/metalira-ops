/**
 * Slice L2.17, owner decision (4 Dec 2026): a worker's incident photo needs their
 * acknowledgement of the photo notice (version 2.0 is the employment lawyer's wording). Without it the server uploads nothing and answers `photo_consent`; the
 * database refuses the attach too (MLINA, tests/rls/incidents.test.ts). The notice is versioned
 * like the clock-in notices and kept apart from them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const admin = vi.hoisted(() => ({ calls: 0 }));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => {
    admin.calls += 1;
    throw new Error("no upload expected");
  },
}));

import {
  CONSENT_KINDS,
  INCIDENT_PHOTO_CONSENT_KIND,
  INCIDENT_PHOTO_NOTICE,
  consentVersionMajor,
  incidentPhotoNotice,
} from "@/lib/messages/consent";
import {
  hasCurrentIncidentPhotoNotice,
  hasIncidentPhotoConsent,
  runUploadIncidentPhoto,
} from "@/server/workforce/incidents";

const ORG = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const INCIDENT = "44444444-4444-4444-8444-444444444444";
const WEBP = new Uint8Array(Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00", "binary"));

/** A worker session whose consent rows are `rows`; records the filters asked for. */
function ctxWith(rows: { notice_version: string }[]) {
  const filters: [string, unknown][] = [];
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "limit"]) builder[m] = () => builder;
  builder.eq = (col: string, value: unknown) => {
    filters.push([col, value]);
    return builder;
  };
  builder.is = (col: string, value: unknown) => {
    filters.push([col, value]);
    return builder;
  };
  builder.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows, error: null });
  const supabase = {
    from: (table: string) => {
      filters.push(["table", table]);
      return builder;
    },
  };
  return {
    ctx: { supabase, organisationId: ORG, workerId: WORKER } as never,
    filters,
  };
}

const input = {
  owner: { organisationId: ORG, workerId: WORKER },
  incidentId: INCIDENT,
  position: 1,
};

beforeEach(() => {
  admin.calls = 0;
});

describe("the incident photo notice", () => {
  it("is its own versioned notice, apart from the clock-in notices", () => {
    expect(INCIDENT_PHOTO_CONSENT_KIND).toBe("incident_photo");
    expect(INCIDENT_PHOTO_NOTICE.version).toMatch(/^\d{1,3}\.\d{1,3}$/);
    expect((CONSENT_KINDS as readonly string[]).includes(INCIDENT_PHOTO_CONSENT_KIND)).toBe(false);
  });

  it("is the employment lawyer's wording (4 Dec 2026), version 2.0, with the company's name", () => {
    const notice = incidentPhotoNotice("Coastline Guards Ltd");
    expect(notice.version).toBe("2.0");
    expect(notice.agree).toBe("I acknowledge");
    expect(notice.body).toEqual([
      "This photo is captured and processed by Coastline Guards Ltd solely for workplace incident documentation, safety compliance, and operational review under our legitimate interests and legal obligations. Avoid capturing bystanders or sensitive personal data unrelated to the incident.",
    ]);
    expect(notice.body.join(" ")).not.toMatch(/consent|agree/i);
  });

  it("uploads with an open acknowledgement of any version (as MLINA); the form asks for the current one", async () => {
    const major = consentVersionMajor(INCIDENT_PHOTO_NOTICE.version)!;
    const current = ctxWith([{ notice_version: `${major}.0` }]);
    expect(await hasIncidentPhotoConsent(current.ctx)).toBe(true);
    expect(current.filters).toEqual(
      expect.arrayContaining([
        ["table", "worker_consents"],
        ["worker_id", WORKER],
        ["kind", "incident_photo"],
        ["withdrawn_at", null],
      ]),
    );
    expect(await hasIncidentPhotoConsent(ctxWith([{ notice_version: "1.0" }]).ctx)).toBe(true);
    expect(await hasIncidentPhotoConsent(ctxWith([]).ctx)).toBe(false);

    const form = (rows: { notice_version: string }[]) => {
      const c = ctxWith(rows).ctx as unknown as { supabase: never };
      return hasCurrentIncidentPhotoNotice(c.supabase, WORKER);
    };
    expect(await form([{ notice_version: `${major}.0` }])).toBe(true);
    expect(await form([{ notice_version: "1.0" }])).toBe(false);
    expect(await form([])).toBe(false);
  });

  it("uploads nothing without it and answers photo_consent", async () => {
    const result = await runUploadIncidentPhoto(
      ctxWith([]).ctx,
      input,
      new Blob([WEBP], { type: "image/webp" }),
    );
    expect(result).toEqual({ ok: false, code: "photo_consent" });
    expect(admin.calls).toBe(0);
  });
});
