/**
 * Looking whether the phone has someone's store never costs them what is being saved in it at that
 * moment (docs/PHASE_14.md "14.3"): Dexie.exists opens a missing database and then deletes it.
 */
import "fake-indexeddb/auto";

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { IdCardFace } from "@/lib/id-cards";
import {
  claimChatPhone,
  deleteChatPhone,
  readSavedChats,
  readUnsent,
  saveUnsent,
} from "@/lib/offline/chat-store";
import { forgetIdCard, saveIdCard, savedIdCard } from "@/lib/offline/id-card";

const ORG = "0b6f8a8e-2c4e-4d4f-9a39-0d6a2f2b8a01";
const PERSON = "6f1c3a52-9b0e-4c7e-8d0a-4d8f7c6b5a01";
const chat = { organisationId: ORG, userId: PERSON };
const card = { organisationId: ORG, workerId: PERSON };

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
});
afterEach(async () => {
  await deleteChatPhone(chat);
  await forgetIdCard(card);
  vi.unstubAllGlobals();
});

describe("looking while something is saved for the first time", () => {
  it("a message written and not sent stays", async () => {
    await claimChatPhone(chat);
    const row = {
      key: "k",
      conversationId: "c",
      title: "Night team",
      body: "On my way",
      afterSeq: 0,
      at: new Date().toISOString(),
    };
    await Promise.all([readSavedChats(chat), readUnsent(chat), saveUnsent(chat, row)]);
    expect(await readUnsent(chat)).toEqual([row]);
  });

  it("an ID card stays", async () => {
    const saved = {
      face: {} as IdCardFace,
      validUntil: "2099-01-01",
      checkedAt: new Date().toISOString(),
      timeZone: "Africa/Lagos",
    };
    await Promise.all([savedIdCard(card, "2026-12-23"), saveIdCard(card, saved)]);
    expect(await savedIdCard(card, "2026-12-23")).toMatchObject(saved);
  });

  it("no store on the phone is looked for that way, the clock-in queue's included", () => {
    const folder = path.join(process.cwd(), "src/lib/offline");
    for (const file of readdirSync(folder)) {
      const code = readFileSync(path.join(folder, file), "utf8").replace(/\/\/.*|\/?\*.*/g, "");
      expect(code, file).not.toMatch(/Dexie\.exists/);
    }
  });
});
