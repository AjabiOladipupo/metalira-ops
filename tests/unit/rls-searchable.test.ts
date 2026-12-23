import { expect, it } from "vitest";

import { searchable } from "../rls/helpers/searchable";

it("finds a short number anywhere but in an id or a time", () => {
  const id = "0a5678c1-1111-4111-8111-567856785678";
  const at = "2026-12-23T05:06:07.856789+00:00";
  expect(searchable({ id, at, ids: [id], deep: { at } })).not.toContain("5678");
  expect(searchable({ id, last4: "5678" })).toContain("5678");
  expect(searchable({ id, n: 5678 })).toContain("5678");
  expect(searchable({ sites: ["Gate 5678"] })).toContain("5678");
  // Beside an id in a longer text, or as a key, it still counts.
  expect(searchable({ note: `${id} 5678` })).toContain("5678");
  expect(searchable({ rsa_5678: true })).toContain("5678");
});
