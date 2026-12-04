/**
 * Slice L2.17, security review L7: the incident form's cached site and kind names are cleared from
 * the phone at sign-out, for every worker who used it, and nothing else in storage is touched.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearIncidentFormChoices,
  readIncidentFormChoices,
  writeIncidentFormChoices,
} from "@/lib/incidents-form-cache";

class MemoryStorage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  key(i: number) {
    return [...this.items.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.items.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.items.set(k, v);
  }
  removeItem(k: string) {
    this.items.delete(k);
  }
}

const A = {
  organisationId: "11111111-1111-4111-8111-111111111111",
  workerId: "22222222-2222-4222-8222-222222222222",
};
const B = { ...A, workerId: "33333333-3333-4333-8333-333333333333" };
const choices = {
  sites: [{ id: "44444444-4444-4444-8444-444444444444", name: "Apapa Warehouse 3" }],
  kinds: [{ id: "55555555-5555-4555-8555-555555555555", name: "Security" }],
  photoConsent: true,
};

beforeEach(() => {
  (globalThis as { localStorage?: unknown }).localStorage = new MemoryStorage();
});

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("the incident form's cached choices", () => {
  it("are kept per worker and cleared for every worker at sign-out", () => {
    writeIncidentFormChoices(A, choices);
    writeIncidentFormChoices(B, choices);
    localStorage.setItem("metalira.theme", "dark");
    expect(readIncidentFormChoices(A)).toEqual(choices);
    clearIncidentFormChoices();
    expect(readIncidentFormChoices(A)).toBeNull();
    expect(readIncidentFormChoices(B)).toBeNull();
    expect(localStorage.getItem("metalira.theme")).toBe("dark");
  });

  it("never throws when storage is blocked", () => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    expect(() => clearIncidentFormChoices()).not.toThrow();
    expect(readIncidentFormChoices(A)).toBeNull();
  });
});
