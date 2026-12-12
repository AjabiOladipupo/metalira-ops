/**
 * Slice 9.6, owner decision 4 (11 Dec 2026): worker names are replaced by codes before anything
 * goes to the AI service, and put back on screen.
 */
import { describe, expect, it } from "vitest";

import {
  containsName,
  NOT_NAMES,
  Pseudonymiser,
  type KnownPerson,
} from "@/server/lira/worker/pseudonymise";

const PEOPLE: KnownPerson[] = [
  { name: "Musa Ibrahim", kind: "self" },
  { name: "Kola Adebayo", kind: "supervisor" },
  { name: "Amaka Udo", kind: "worker" },
  { name: "Ngozi Eze-Okafor", kind: "worker" },
  { name: "Chidi Nwosu", kind: "manager" },
  { name: "Sunday Bello", kind: "worker" },
];

describe("Pseudonymiser", () => {
  const p = new Pseudonymiser(PEOPLE);

  it("gives the worker asking W1, then supervisors, workers and managers their own codes", () => {
    expect(p.codes()).toEqual([
      { code: "Worker W1", kind: "self" },
      { code: "Supervisor S1", kind: "supervisor" },
      { code: "Worker W2", kind: "worker" },
      { code: "Worker W3", kind: "worker" },
      { code: "Worker W4", kind: "worker" },
      { code: "Manager M1", kind: "manager" },
    ]);
  });

  it("replaces full names in either order and any case, and single names", () => {
    expect(p.mask("I'm Musa Ibrahim. Is Kola my supervisor?")).toBe(
      "I'm Worker W1. Is Supervisor S1 my supervisor?",
    );
    expect(p.mask("IBRAHIM musa asked")).toBe("Worker W1 asked");
    expect(p.mask("What are amaka's hours, and Ngozi Eze-Okafor's?")).toBe(
      "What are Worker W2's hours, and Worker W3's?",
    );
    expect(p.mask("Did Mr Nwosu approve it?")).toBe("Did Mr Manager M1 approve it?");
  });

  it("leaves a word that is also a name alone, but always replaces the full name", () => {
    expect(NOT_NAMES.has("sunday")).toBe(true);
    expect(p.mask("My shift on Sunday")).toBe("My shift on Sunday");
    expect(p.mask("Is Sunday Bello in today?")).toBe("Is Worker W4 in today?");
    expect(p.mask("Is Bello in today?")).toBe("Is Worker W4 in today?");
  });

  it("puts the names back in the answer", () => {
    expect(p.unmask("Worker W1, your supervisor is Supervisor S1.")).toBe(
      "Musa Ibrahim, your supervisor is Kola Adebayo.",
    );
    expect(p.unmask("I can't look at W2's record.")).toBe("I can't look at Amaka Udo's record.");
    expect(p.unmask("Worker W12 isn't known")).toBe("Worker W12 isn't known");
  });

  it("masks every string in a tool result and keeps keys and numbers", () => {
    const result = {
      approvedBy: "Kola Adebayo",
      days: [{ note: "Fixed by Chidi Nwosu", minutes: 480 }],
      worker: "Musa Ibrahim",
    };
    expect(p.maskDeep(result)).toEqual({
      approvedBy: "Supervisor S1",
      days: [{ note: "Fixed by Manager M1", minutes: 480 }],
      worker: "Worker W1",
    });
    expect(p.unmaskDeep(p.maskDeep(result))).toEqual(result);
  });

  it("lets no known name through in anything it masks", () => {
    const texts = [
      "Hi, I am Musa Ibrahim (staff CS-0002). Kola Adebayo said Amaka Udo and Ngozi Eze-Okafor swapped.",
      "MUSA, KOLA, AMAKA, NGOZI, CHIDI, NWOSU, IBRAHIM, ADEBAYO, UDO, EZE-OKAFOR, BELLO",
      "Tell Chidi Nwosu that Sunday Bello was late",
      JSON.stringify({ a: "Musa", b: ["kola adebayo"], c: { d: "Amaka" } }),
    ];
    for (const text of texts) {
      const masked = p.mask(text);
      expect(containsName(masked, PEOPLE), masked).toBe(false);
    }
    const deep = p.maskDeep({ x: texts, y: { z: texts[0] } });
    expect(containsName(JSON.stringify(deep), PEOPLE)).toBe(false);
  });

  it("skips empty or one-letter names and never doubles a person", () => {
    const q = new Pseudonymiser([
      { name: " ", kind: "worker" },
      { name: "A", kind: "worker" },
      { name: "Musa Ibrahim", kind: "self" },
      { name: "musa  ibrahim", kind: "worker" },
    ]);
    expect(q.codes()).toEqual([{ code: "Worker W1", kind: "self" }]);
  });
});
