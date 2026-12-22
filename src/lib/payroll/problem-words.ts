/**
 * Slice 13.2: the database still says "anomaly" and "acknowledge" (its functions are unchanged).
 * These are the same refusals in the words the run's screens use, with their counts kept. Any
 * other message comes back as it is. Pure.
 */
const SAME: Record<string, string> = {
  "A blocking anomaly is fixed, not acknowledged.":
    "A problem under Must fix is fixed, not marked as checked.",
  "Anomalies are acknowledged while the run is a draft.":
    "Things are marked as checked while the run is a draft.",
  "Anomalies on this run block it or aren't acknowledged. Return it to HR.":
    "This run still has problems to fix or check. Return it to HR.",
  "Some of those anomalies aren't on this run. Reload the page.":
    "Some of those aren't on this run. Reload the page.",
  "Only a draft run's anomalies change.": "Only a draft run's problems change.",
};

export function problemWords(message: string): string {
  const same = SAME[message];
  if (same) return same;
  const fix = /^(\d+) blocking \w+ must be fixed before submitting\.$/.exec(message);
  if (fix) return `Fix ${fix[1]} under Must fix before submitting.`;
  const check = /^Acknowledge (\d+) more \w+ before submitting\.$/.exec(message);
  if (check) return `Check ${check[1]} more under Please check before submitting.`;
  const choose = /^Choose 1 to (\d+) anomalies\.$/.exec(message);
  if (choose) return `Choose 1 to ${choose[1]} at a time.`;
  return message;
}
