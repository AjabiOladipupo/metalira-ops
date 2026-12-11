/**
 * Slice 8.2 review L1 and L2: scope text the app (src/lib/project-scope.ts) and the database
 * (private.project_scope_text) must agree on, string by string. Used by
 * tests/unit/projects/scope.test.ts and tests/rls/project-scope.test.ts.
 */

/** Refused as amounts (MLSC9 in the database). */
export const AMOUNT_CASES: readonly string[] = [
  "₦2,000,000 for design",
  "NGN 50k",
  "500 naira",
  "20 kobo",
  "$300",
  "USD 400",
  "about 300 dollars",
  "one dollar",
  "N2,500,000 extra",
  "Budget N 2.5m",
  "(N500)",
  "50k more",
  "2.5 million on materials",
  "3bn contract",
  "1.2 billion",
  "￥ is fine but ＄5 is not",
  "Ｎ2,000",
];

/** Refused as personal numbers (22023 in the database). */
export const NUMBER_CASES: readonly string[] = [
  "Call 08031234567",
  "Call 0803.123.4567",
  "Account 0123/456/789",
  "Phone (0803) 123 4567",
  "Call ０８０３１２３４５６７",
  "NIN 123_456_789_01",
];

/** Allowed. */
export const ALLOWED_CASES: readonly string[] = [
  "40 doors and 12 windows",
  "3 m of cable",
  "A 40m fence",
  "5kg of nails, 10km of road",
  "Phase 2 by 15/01/2027",
  "Gate 3, post 12, 22:30",
  "Nairaland forum and Kobokobo street sign",
  "North wing (N wing)",
  "2 gates\n3 fences",
  "Milestone 1 of 4",
];
