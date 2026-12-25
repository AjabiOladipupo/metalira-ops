import "fake-indexeddb/auto";

import { beforeAll, describe, expect, it, vi } from "vitest";

import { QueueDb } from "@/lib/offline/db";
import { enqueue } from "@/lib/offline/queue";
import { drainQueue } from "@/lib/offline/sync-engine";
import { classifyRequest } from "@/lib/offline/sw-routes";
import { proxyDecision } from "@/lib/auth/routes";
import { sealForServer } from "@/lib/tablet/envelope";
import { normaliseCode } from "@/lib/tablet/shared";
import { codeHash, devicePublicKey, newCode, openEnvelope } from "@/server/tablet/keys";

beforeAll(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
});

const device = "3f1e8d2a-5b6c-4d7e-8f90-1a2b3c4d5e6f";
const other = "9a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
const value = {
  s: "SF-0007",
  p: "482913",
  i: device,
  k: "clock_in" as const,
  t: 1_800_000_000_000,
};

describe("the tablet's sealed PIN", () => {
  it("opens only on the server, for that tablet, unchanged", async () => {
    const envelope = await sealForServer(devicePublicKey(device), device, value);
    expect(JSON.stringify(envelope)).not.toContain(value.p);
    expect(JSON.parse(openEnvelope(device, envelope)!)).toEqual(value);
    expect(openEnvelope(other, envelope)).toBeNull();
    const data = Buffer.from(envelope.c, "base64");
    data[0] = data[0]! ^ 1;
    expect(openEnvelope(device, { ...envelope, c: data.toString("base64") })).toBeNull();
  });

  it("reads a code however it is typed", () => {
    const code = newCode();
    expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
    const typed = `${code.slice(0, 4).toLowerCase()} - ${code.slice(4)}`;
    expect(normaliseCode(typed)).toBe(code);
    expect(codeHash(typed)).toBe(codeHash(code));
  });
});

describe("the tablet's page and queue", () => {
  it("is open without a session, and only its page load is handled by the service worker", () => {
    expect(proxyDecision("/m/tablet", "", false)).toEqual({ type: "next" });
    expect(
      classifyRequest({
        method: "POST",
        url: new URL("https://app.example/api/tablet/punch"),
        origin: "https://app.example",
        mode: "cors",
        headers: new Headers(),
      }),
    ).toBe("passthrough");
  });

  it("goes on past a punch that alone must wait, and deletes what was sent", async () => {
    const db = new QueueDb({ organisationId: other, workerId: device });
    await enqueue(db, { kind: "test_ping", payload: { note: "waits" } });
    await enqueue(db, { kind: "test_ping", payload: { note: "goes" } });
    const report = await drainQueue(
      db,
      {
        async send(item) {
          return item.kind === "test_ping" && item.payload.note === "waits"
            ? { ok: false, retryable: true, error: "rate_limited", skip: true }
            : { ok: true };
        },
      },
      { locks: null, force: true },
    );
    expect(report.sent).toBe(1);
    expect(report.retried).toBe(1);
    expect(await db.punchQueue.count()).toBe(1);
    await db.delete();
  });

  it("never sends a person's later punch ahead of one that is waiting", async () => {
    const db = new QueueDb({ organisationId: device, workerId: other });
    for (const note of ["a-in", "a-out", "b-in"]) {
      await enqueue(db, { kind: "test_ping", payload: { note } });
      await new Promise((r) => setTimeout(r, 2));
    }
    const tried: string[] = [];
    const sender = {
      groupOf: (item: { kind: string; payload: unknown }) =>
        (item.payload as { note: string }).note[0]!,
      async send(item: { payload: unknown }) {
        const { note } = item.payload as { note: string };
        tried.push(note);
        return note === "a-in"
          ? ({ ok: false, retryable: true, error: "server_error", skip: true } as const)
          : ({ ok: true } as const);
      },
    };
    await drainQueue(db, sender, { locks: null, force: true });
    // The next run too, while the first is still backing off.
    await drainQueue(db, sender, { locks: null });
    expect(tried).toEqual(["a-in", "b-in"]);
    expect(await db.punchQueue.count()).toBe(2);
    await db.delete();
  });
});
