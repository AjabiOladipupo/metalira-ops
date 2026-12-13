import { Status, type StatusTone } from "@/components/status";
import { HEALTH_BAND_LABELS, type Health, type HealthBand } from "@/lib/admin/health";

/** Slice AP.2: a company's health score as a word and a dot (never colour alone). */
const TONE: Record<HealthBand, StatusTone> = {
  healthy: "done",
  watch: "partial",
  at_risk: "action",
};

export function HealthBadge({ health }: { health: Health }) {
  return (
    <Status tone={health.atRisk ? "action" : TONE[health.band]}>
      <span className="tabular-nums">{health.score}</span> {HEALTH_BAND_LABELS[health.band]}
    </Status>
  );
}
