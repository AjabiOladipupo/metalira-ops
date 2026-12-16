import Link from "next/link";

import { cn } from "@/lib/utils";

type KpiTileProps = {
  label: string;
  value: string;
  /** Delta or context in words, e.g. "vs ₦13.10m same point in Sep". */
  note?: string;
  href?: string;
  /** outline: needs attention tiles; filled: period summary tiles on surface. */
  variant?: "outline" | "filled";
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
  className,
}: KpiTileProps) {
  const classes = cn(
    "flex flex-col gap-1.5 rounded-lg border p-4 text-foreground no-underline transition-colors",
    variant === "outline" ? "fx-frost border-line" : "border-surface bg-surface",
    href && "hover:border-foreground hover:text-foreground",
    className,
  );
  const body = (
    <>
      <span className="type-label text-fg-muted">{label}</span>
      <span className="type-kpi">{value}</span>
      {note ? <span className="type-caption text-fg-muted">{note}</span> : null}
    </>
  );

  return href ? (
    <Link href={href} data-fx-tilt="4" className={classes}>
      {body}
    </Link>
  ) : (
    <div data-fx-tilt="4" className={classes}>
      {body}
    </div>
  );
}
