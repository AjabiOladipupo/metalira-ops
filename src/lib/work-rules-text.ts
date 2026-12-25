import { formatMultiplier } from "@/lib/payroll/rule-set";
import { formatMinutes } from "@/lib/timesheets/minutes";
import type { WorkRules } from "@/lib/work-rules";

/** A version's rules in short sentences, for Settings. */
export function describeWorkRules(v: WorkRules): string[] {
  const out: string[] = [];
  const how = {
    off: null,
    record: "clocked",
    ask: "asked at clock-out",
    auto: "taken off automatically",
  }[v.breakMode];
  if (how) {
    out.push(
      `${formatMinutes(v.breakMinutes)} ${v.breakPaid ? "paid" : "unpaid"} break from ${formatMinutes(v.breakAfterMinutes)}, ${how}`,
    );
    if (!v.breakPaid && v.breakBilling === "paid") out.push("Clients billed paid time");
  }
  if (v.warnRestDay) out.push("Weekly rest warning");
  const caps = [
    v.capDayMinutes === null ? null : `day ${formatMinutes(v.capDayMinutes)}`,
    v.capNightMinutes === null ? null : `night ${formatMinutes(v.capNightMinutes)}`,
  ].filter(Boolean);
  if (caps.length > 0) {
    out.push(`Longest shift ${caps.join(", ")}${v.blockOverCap ? ", longer refused" : ""}`);
  }
  if (v.otAfterMinutes !== null)
    out.push(`Overtime after ${formatMinutes(v.otAfterMinutes)} a day`);
  const rates = [
    v.otWeekdayBps === null ? null : `${formatMultiplier(v.otWeekdayBps)} working days`,
    v.otRestDayBps === null ? null : `${formatMultiplier(v.otRestDayBps)} rest days`,
    v.otHolidayBps === null ? null : `${formatMultiplier(v.otHolidayBps)} public holidays`,
  ].filter(Boolean);
  if (rates.length > 0) out.push(`Rates ${rates.join(", ")}`);
  return out.length > 0 ? out : ["Today's rules"];
}
