import "server-only";

/**
 * The generic column mapping (slice 6.4; docs/PHASE_6.md decision 22): the person says which
 * column holds each value, starting from a guess made from the column titles
 * (`suggestColumnMap` in src/lib/billing/statement-format.ts). Saved per account as a
 * `statement_formats` row of kind `generic`.
 */
export const generic = {
  kind: "generic" as const,
  label: "Your own columns",
  defaultName: "Mapped columns",
};
