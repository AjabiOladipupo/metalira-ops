import Link from "next/link";

import { cn } from "@/lib/utils";

type KpiTileProps = {
  label: string;
  value: string;
  /** Delta or context in words, e.g. "vs ₦13.10m same point in Sep". */
  note?: string;
  href?: string;
  /**
   * outline: needs attention tiles; filled: period summary tiles on surface. Dashboards (slice
   * 13.4, NumberCards): ink, the first card, filled with the text colour; plain, the others. Both
   * have a sentence-case label and a figure that shrinks to stay on one line.
   */
  variant?: "outline" | "filled" | "ink" | "plain";
  /** Ink and plain: the longest figure in the row, so every card in it uses one size. */
  fit?: number;
  className?: string;
};

/**
 * Slice LP.2: frosted glass with a soft shadow; with a mouse it leans up to 4° toward the pointer
 * and lights its edge (src/components/effects/effects.tsx). The figure stays upright text.
 */
export function KpiTile({
  label,
  value,
  note,
  href,
  variant = "outline",
  fit,
  className,
}: KpiTileProps) {
  const ink = variant === "ink";
  const dashboard = ink || variant === "plain";
  const classes = cn(
    "flex flex-col gap-1.5 rounded-lg border p-4 no-underline transition-colors",
    ink ? "border-foreground bg-foreground text-background" : "text-foreground",
    variant === "filled" && "border-surface bg-surface",
    (variant === "outline" || variant === "plain") && "fx-frost border-line",
    dashboard && "@container min-w-0",
    href && !ink && "hover:border-foreground hover:text-foreground",
    className,
  );
  const quiet = ink ? "text-background/80" : "text-fg-muted";
  const body = (
    <>
      <span className={cn(dashboard ? "type-body" : "type-label", quiet)}>{label}</span>
      <span
        className={cn("type-kpi", dashboard && "[overflow-wrap:anywhere]")}
        // The widest digits are about 0.62em, so `value` fits its card at any width.
        style={
          dashboard
            ? {
                fontSize: `clamp(15px, ${Math.floor(150 / Math.max(fit ?? value.length, 5))}cqi, ${ink ? 31 : 26}px)`,
              }
            : undefined
        }
      >
        {value}
      </span>
      {note ? <span className={cn("type-caption", quiet)}>{note}</span> : null}
    </>
  );

  return href ? (
    <Link href={href} data-fx-tilt="4" className={classes}>
      {body}
    </Link>
  ) : (
    // data-no-fx: the app's glass must not replace the ink card's fill.
    <div data-fx-tilt="4" data-no-fx={ink ? "" : undefined} className={classes}>
      {body}
    </div>
  );
}
