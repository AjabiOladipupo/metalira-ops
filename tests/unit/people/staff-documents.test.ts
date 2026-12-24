/**
 * Slice 2.1, the parts that need no database (tests/rls/staff-documents.test.ts has the rest):
 * - a document's link: 60 seconds, one login, one paper, one side (manager or the person);
 * - the file's answer: a download named "document", never kept, nothing without a good link;
 * - the four choices of who opens a type; what Home and the morning email say;
 * - the files in parts: names, the README, and a file that couldn't be read marks the part.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const user = { id: "22222222-2222-4222-8222-222222222222" as string | null };
const rpc = vi.fn();
const download = vi.fn();
const remove = vi.fn();
const adminRpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    auth: { getUser: async () => ({ data: { user: user.id ? { id: user.id } : null } }) },
    rpc,
  }),
}));
vi.mock("@/server/supabase/admin", () => ({
  createAdminSupabase: () => ({
    storage: { from: () => ({ download, remove }) },
    rpc: adminRpc,
  }),
}));

import { buildToday } from "@/lib/home/today";
import { DOCUMENT_ACCESS, accessFlags, accessOfType, opensToMore } from "@/lib/staff-documents";
import { writeFilePart } from "@/server/data-export/file-parts";
import { checkExportLink, signedExportLink } from "@/server/data-export/links";
import { documentsInput, loadDocumentsForLira } from "@/server/lira/reads/staff-documents";
import { digestFacts } from "@/server/home/daily-digest";
import { serveStaffDocument } from "@/server/people/staff-document-file";
import { checkDocumentLink, signedDocumentLink } from "@/server/people/staff-document-links";
import { addDocument, askedMessage, correctDocumentSchema } from "@/server/people/staff-documents";

import { collector, unzip } from "../../helpers/unzip";
import { fakeSupabase } from "../data-export/fake-supabase";

const ORG = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const DOC = "33333333-3333-4333-8333-333333333333";
const now = new Date("2027-01-12T09:00:00Z");
const link = { organisationId: ORG, userId: USER, documentId: DOC, own: false };
const query = (href: string) => new URL(href, "https://ops.test").searchParams;

beforeEach(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 9).toString("base64"));
  user.id = USER;
  rpc.mockReset();
  download.mockReset();
  remove.mockReset();
  adminRpc.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("a document's link", () => {
  it("works for its login, paper and side, for 60 seconds", () => {
    const params = query(signedDocumentLink(link, now));
    const at = (s: number) => new Date(now.getTime() + s * 1000);
    expect(checkDocumentLink(params, USER, false, at(59))).toEqual({
      ok: true,
      organisationId: ORG,
      documentId: DOC,
    });
    expect(checkDocumentLink(params, USER, false, at(61))).toEqual({ ok: false, expired: true });
    // Another login, and the person's side of the same paper.
    expect(checkDocumentLink(params, ORG, false, at(1)).ok).toBe(false);
    expect(checkDocumentLink(params, USER, true, at(1)).ok).toBe(false);
    // Another paper, or a longer life, written into the link by hand.
    for (const [k, v] of [
      ["d", ORG],
      ["exp", String(Number(params.get("exp")) + 3600)],
      ["org", DOC],
      ["sig", ""],
    ] as const) {
      const changed = new URLSearchParams(params);
      changed.set(k, v);
      expect(checkDocumentLink(changed, USER, false, at(1)), k).toEqual({
        ok: false,
        expired: false,
      });
    }
  });
});

describe("the file's answer", () => {
  const ask = (href: string, headers?: Record<string, string>) =>
    serveStaffDocument(new Request(new URL(href, "https://ops.test"), { headers }), false);
  const good = () => signedDocumentLink(link);

  it("is a download named document, never kept, with the checked type", async () => {
    rpc.mockResolvedValue({
      data: [{ storage_path: `${ORG}/${DOC}.pdf`, mime_type: "application/pdf", file_ext: "pdf" }],
      error: null,
    });
    download.mockResolvedValue({ data: new Blob(["%PDF-1.4"]), error: null });
    const res = await ask(good());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="document.pdf"');
    expect(res.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("%PDF-1.4");
  });

  it("asks the database again, and reads no file when it says no", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "MLSD2" } });
    expect((await ask(good())).status).toBe(403);
    expect(rpc).toHaveBeenCalledWith("worker_document_file", {
      p_organisation_id: ORG,
      p_document_id: DOC,
      p_own: false,
    });
    expect(download).not.toHaveBeenCalled();
  });

  it("refuses signed out, late, forged and from another site, before the database", async () => {
    expect((await ask(signedDocumentLink(link, new Date(Date.now() - 120_000)))).status).toBe(410);
    expect((await ask(`${good()}x`)).status).toBe(403);
    expect((await ask(good(), { "sec-fetch-site": "cross-site" })).status).toBe(403);
    user.id = null;
    expect((await ask(good())).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("who opens a type", () => {
  it("is one of four choices, each more open than the one before", () => {
    for (const a of DOCUMENT_ACCESS) expect(accessOfType(accessFlags(a))).toBe(a);
    expect(opensToMore("restricted", "ordinary")).toBe(true);
    expect(opensToMore("team", "hr_only")).toBe(false);
  });

  it("the right person is needed for a wrong one", () => {
    const base = { documentId: DOC, reason: "Not his", kind: "wrong_person" };
    expect(correctDocumentSchema.safeParse(base).success).toBe(false);
    expect(correctDocumentSchema.safeParse({ ...base, toWorkerId: ORG }).success).toBe(true);
    expect(
      correctDocumentSchema.safeParse({ ...base, kind: "wrong_file", reason: "NIN 12345678901" })
        .success,
    ).toBe(false);
  });

  it("says who was asked and who wasn't", () => {
    const notice = { organisationId: ORG, workerId: USER, itemId: DOC };
    expect(askedMessage({ sent: [notice], already: 2, capped: 0, skipped: 1 })).toBe(
      "Asked 1 person. 2 people were asked in the last 3 days, or sent it already. 1 person can't be asked.",
    );
  });
});

describe("Home and the morning email", () => {
  it("count what to check and what runs out, and say nothing while Documents is off", () => {
    const row = buildToday({ staffDocuments: { waiting: 3, expiring: 6 } }).rows[0]!;
    expect(row).toMatchObject({
      figure: "9",
      sentence: "3 documents to check. 6 documents expired or expiring soon.",
      action: { href: "/app/people/documents?list=waiting" },
    });
    expect(buildToday({ staffDocuments: { waiting: 0, expiring: 0 } }).rows).toEqual([]);
    const keys = new Set(["staff_documents"] as const);
    expect(
      digestFacts(keys, { documents_waiting: 1, documents_expiring: 0 }, "2027-01-01", "/app/leave")
        .home.staffDocuments,
    ).toEqual({ waiting: 1, expiring: 0 });
    // The database leaves the counts out while Documents is off: no row, not "couldn't check".
    const off = digestFacts(keys, {}, "2027-01-01", "/app/leave").home;
    expect(off.staffDocuments).toBeUndefined();
    expect(buildToday(off).unavailable).toEqual([]);
  });
});

describe("adding a file", () => {
  const data = {
    workerId: USER,
    typeId: DOC,
    fileId: DOC,
    fileExt: "pdf" as const,
    issuedOn: undefined,
    expiresOn: undefined,
    replaces: undefined,
  };
  const ctx = { supabase: { rpc }, organisationId: ORG, userId: USER } as never;

  it("deletes the upload whichever step refuses it, and keeps it when the paper is on", async () => {
    download.mockResolvedValue({ data: new Blob(["%PDF-1.4\n%%EOF\n"]), error: null });
    remove.mockResolvedValue({ data: [], error: null });
    const path = `${ORG}/${DOC}.pdf`;
    let check: unknown = { data: null, error: { code: "MLSD4", message: "No." } };
    let refused: string | null = path;
    adminRpc.mockImplementation(async (fn: string) =>
      fn === "refuse_worker_document_upload" ? { data: refused, error: null } : check,
    );
    await expect(addDocument(ctx, data as never, false)).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
    expect(adminRpc).toHaveBeenLastCalledWith("refuse_worker_document_upload", {
      p_organisation_id: ORG,
      p_file_id: DOC,
      p_actor: USER,
    });
    expect(remove).toHaveBeenLastCalledWith([path]);

    check = { data: null, error: null };
    rpc.mockResolvedValueOnce({ data: null, error: { code: "MLSD6", message: "Full." } });
    await expect(addDocument(ctx, data as never, false)).rejects.toThrow();
    expect(remove).toHaveBeenCalledTimes(2);

    // The same file sent twice at once: the other one is on record, so nothing is deleted.
    refused = null;
    rpc.mockResolvedValueOnce({ data: null, error: { code: "MLSD4", message: "Used." } });
    await expect(addDocument(ctx, data as never, false)).rejects.toThrow();
    expect(remove).toHaveBeenCalledTimes(2);

    rpc.mockResolvedValueOnce({ data: DOC, error: null });
    expect(await addDocument(ctx, data as never, false)).toEqual({ id: DOC });
    expect(remove).toHaveBeenCalledTimes(2);
  });
});

describe("the files in parts", () => {
  it("a part's link is for that part", () => {
    const owner = { organisationId: ORG, userId: USER };
    const params = query(signedExportLink({ kind: "files", part: "2026-3" }, owner, now).href);
    const given = { exp: params.get("exp"), sig: params.get("sig") };
    expect(checkExportLink({ kind: "files", part: "2026-3" }, owner, given, now)).toBe("ok");
    expect(checkExportLink({ kind: "files", part: "2026-4" }, owner, given, now)).toBe("invalid");
  });

  it("holds its files in the export's folders, and names one it couldn't read", async () => {
    const path = `${ORG}/${DOC}.pdf`;
    const missing = `${ORG}/${USER}.pdf`;
    const fake = fakeSupabase({
      objects: { [`staff-documents/${path}`]: new TextEncoder().encode("%PDF-1.4") },
      rpc: { log_audit: () => ({ data: null, error: null }) },
    });
    const out = collector();
    const done = await writeFilePart(
      {
        supabase: fake.client as never,
        admin: fake.client as never,
        organisationId: ORG,
        madeBy: "Kola",
        plan: {
          exportId: DOC,
          part: "2026-3",
          companyName: "Palmgrove Foods",
          objects: [
            { bucket: "staff-documents", name: path, sizeBytes: 8 },
            { bucket: "staff-documents", name: missing, sizeBytes: 8 },
          ],
        },
      },
      out.sink,
    );
    expect(done).toEqual({ files: 1, missed: 1 });
    const files = unzip(out.bytes());
    expect([...files.keys()]).toEqual([
      `files/staff-documents/${DOC}.pdf`,
      "README-files-2026-3.txt",
    ]);
    const readme = new TextDecoder().decode(files.get("README-files-2026-3.txt"));
    expect(readme).toContain("Files: 1 of 2");
    expect(readme).toContain(`NOT COMPLETE`);
    expect(readme).toContain(`${USER}.pdf: couldn't be read`);
  });
});

describe("Lira's one read", () => {
  const ask = (on: boolean) => {
    const fake = fakeSupabase({
      tables: { organisations: [{ id: ORG, people_enabled: true, documents_enabled: on }] },
      rpc: {
        staff_documents: () => ({
          data: {
            total: 1,
            people: 1,
            not_named: 4,
            rows: [
              {
                worker_id: USER,
                name: "Musa Ibrahim",
                staff_id: "PF-0001",
                type_id: DOC,
                type: "Reference letter",
                opens: true,
                can_ask: true,
              },
            ],
          },
          error: null,
        }),
      },
    });
    return {
      fake,
      answer: loadDocumentsForLira(fake.client as never, ORG, documentsInput.parse({})),
    };
  };

  it("gives names, the type and the date, and counts restricted ones without naming them", async () => {
    const { fake, answer } = ask(true);
    expect(await answer).toEqual({
      which: "missing",
      total: 1,
      people: [
        {
          name: "Musa Ibrahim",
          staffId: "PF-0001",
          document: "Reference letter",
          expiresOn: null,
        },
      ],
      more: 0,
      restrictedNotNamed: 4,
    });
    expect(fake.calls[0]!.args).toMatchObject({ p_lira: true });
  });

  it("reads nothing while Documents is off", async () => {
    const { fake, answer } = ask(false);
    expect((await answer).note).toMatch(/switched off/);
    expect(fake.calls).toEqual([]);
  });
});
