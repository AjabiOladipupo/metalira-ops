import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type LowStockEmailProps = {
  organisationName: string | null;
  /** Item names at or below their reorder level, by store name (no quantities, no values). */
  stores: { name: string; items: string[] }[];
  /** Absolute URL of the Stores page. */
  storesUrl: string;
  appUrl: string;
};

const itemsWord = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;

export function lowStockSubject(count: number): string {
  return `${itemsWord(count)} low in stock`;
}

/**
 * The daily low-stock email (slice 7.2): to a store's keeper and the operations managers, once a
 * day while an item is at or below its reorder level. Counts and item names only: no quantities,
 * no values. The figures are on the Stores page.
 */
export function LowStockEmail({ organisationName, stores, storesUrl, appUrl }: LowStockEmailProps) {
  const company = organisationName ?? "your company";
  const total = stores.reduce((n, s) => n + s.items.length, 0);
  const summary = `${itemsWord(total)} at or below the reorder level in ${stores.length} ${stores.length === 1 ? "store" : "stores"}.`;
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={summary}
      reason={`You received this email because you keep a store or run operations at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>Low stock</EmailHeading>
      <EmailText>{summary}</EmailText>
      {stores.map((s) => (
        <EmailText key={s.name}>
          {s.name}: {s.items.join(", ")}.
        </EmailText>
      ))}
      <EmailButton href={storesUrl}>See the stores</EmailButton>
    </EmailLayout>
  );
}

export default LowStockEmail;
