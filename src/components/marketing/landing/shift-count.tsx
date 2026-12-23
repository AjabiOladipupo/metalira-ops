import { cn } from "@/lib/utils";

import { ATTENDANCE_TILES } from "./screens";

/** The first three tiles of Live attendance, over the lower edge of the team's photograph. */
export function ShiftCount() {
  return (
    <>
      <p className="sr-only">
        From Live attendance at 07:22: 47 people on site, 2 late and 1 no-show.
      </p>
      <div
        inert
        className="absolute right-4 -bottom-8 left-4 grid grid-cols-3 gap-2 rounded-xl border border-line bg-background p-2.5 shadow-[0_24px_48px_-28px_rgb(0_0_0/0.45)] sm:right-auto sm:left-10 sm:w-[400px]"
      >
        {ATTENDANCE_TILES.slice(0, 3).map(([name, count], i) => (
          <span
            key={name}
            className={cn(
              "flex flex-col gap-1 rounded-lg border px-3 py-2.5",
              i === 0 ? "border-foreground bg-foreground text-background" : "border-line",
            )}
          >
            <span className="font-display text-[11px] font-medium tracking-[0.06em] uppercase">
              {name}
            </span>
            <span className="font-display text-[26px] leading-tight font-bold tabular-nums">
              {count}
            </span>
          </span>
        ))}
      </div>
    </>
  );
}
