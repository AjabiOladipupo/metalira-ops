import { cn } from "@/lib/utils";

import { Accent, Head, PAPER } from "./illustrations/ink";

/**
 * Lira's face: a head-and-shoulders portrait drawn with the illustration kit's `Head`
 * (DESIGN_SYSTEM.md "Illustrations": original drawing in the Open Peeps style, Open Peeps by Pablo
 * Stanley is CC0; nothing downloaded or fetched). Black ink in `currentColor`, white in
 * `var(--bg)`, so it inverts in dark mode, and one small accent in `var(--signal)` (an earring).
 * No text. Drawn for 40–56px; the stroke width is worked out for `size` so lines stay about 2px.
 * Always decorative: the control around it carries the name ("Ask Lira").
 */

const VIEW = 48;
/** The head is drawn at this scale inside the 48-unit box. */
const HEAD_SCALE = 0.82;
/** Lines look this wide (px) at display size. */
const DISPLAY_LINE = 2;

export function LiraAvatar({ size = 48, className }: { size?: number; className?: string }) {
  const lw = (DISPLAY_LINE * VIEW) / size;
  const headLw = lw / HEAD_SCALE;
  return (
    <svg
      viewBox={`0 0 ${VIEW} ${VIEW}`}
      width={size}
      height={size}
      aria-hidden
      focusable="false"
      data-lira-avatar=""
      className={cn("shrink-0 text-foreground", className)}
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={lw}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {/* Shoulders and a plain top, cut by the round frame. */}
        <path d="M3 54 C4.5 45 13 40.5 24 40.5 C35 40.5 43.5 45 45 54 Z" fill={PAPER} />
        {/* Neck, drawn over the top's neckline, then the collar. */}
        <path d="M20.6 33 V41.6 C22.8 43 25.2 43 27.4 41.6 V33" fill={PAPER} />
        <path d="M19 40.8 L24 45.6 L29 40.8" />
        <g
          transform={`translate(24 26) scale(${HEAD_SCALE})`}
          strokeWidth={headLw}
          data-lira-head=""
        >
          <Head hair="puff" face="smile" seed={7} lw={headLw} />
        </g>
        {/* The one accent: a small round earring under the viewer's left ear. */}
        <Accent>
          <circle cx={13.4} cy={32} r={1.6} fill="currentColor" stroke="none" />
        </Accent>
      </g>
    </svg>
  );
}
