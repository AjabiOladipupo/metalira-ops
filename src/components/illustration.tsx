import { useId } from "react";

import { cn } from "@/lib/utils";

import { APP_SCENES } from "./illustrations/app";
import { LANDING_SCENES } from "./illustrations/landing";
import { LATER_SCENES } from "./illustrations/later";
import { SHADED_SCENES, ShadedSceneArt } from "./illustrations/shaded";
import { ILLUSTRATION_SIZES, type IllustrationSize, type Scene } from "./illustrations/types";

/**
 * Scenes (DESIGN_SYSTEM.md "Illustrations"). Each scene has two drawings in one inline SVG:
 * - the black-ink scene, where `currentColor` and `var(--bg)` follow the theme (lines and solid
 *   fills invert in dark mode, the "white" areas take the page background);
 * - the shaded 3D version (slice LP.2, src/components/illustrations/shaded.tsx).
 * By default (`variant="auto"`) both are drawn and the page frame picks: inside `.fx-figures`
 * (the manager app, the admin portal, the entry pages) the shaded one shows, elsewhere (the worker
 * app until LP.2b, the landing's role pages) the ink one. `variant="ink"` or `"shaded"` draws one
 * only. The slot table in DESIGN_SYSTEM.md lists where each name goes and at what size.
 */
export const SCENES = {
  ...APP_SCENES,
  ...LATER_SCENES,
  ...LANDING_SCENES,
} satisfies Record<string, Scene>;

export type IllustrationName = keyof typeof SCENES;

export const ILLUSTRATION_NAMES = Object.keys(SCENES) as IllustrationName[];

export type IllustrationVariant = "auto" | "ink" | "shaded";

/** Lines look this wide (px) at display size. */
const DISPLAY_LINE = 2.25;

export function Illustration({
  name,
  size,
  decorative = false,
  label,
  lineAt,
  variant = "auto",
  className,
}: {
  name: IllustrationName;
  /** Slot size; defaults to the size the scene was drawn for. */
  size?: IllustrationSize;
  /** True when the copy beside it already says what it shows (`alt=""`). */
  decorative?: boolean;
  /** Overrides the scene's own description. */
  label?: string;
  /**
   * The display height (px) the line width is set for, when CSS shows the scene at another
   * height (a hero shrunk by `max-w-full` on phones). Defaults to the slot height.
   */
  lineAt?: number;
  /** Which drawing: both, with the page frame picking (default), or one only. */
  variant?: IllustrationVariant;
  className?: string;
}) {
  const id = `fig${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const scene: Scene = SCENES[name];
  const [vw, vh] = scene.viewBox;
  const height = ILLUSTRATION_SIZES[size ?? scene.size];
  const width = Math.round((height * vw) / vh);
  const lw = (DISPLAY_LINE * vh) / (lineAt ?? height);
  const a11y = decorative
    ? ({ "aria-hidden": true } as const)
    : ({ role: "img", "aria-label": label ?? scene.label } as const);
  return (
    <svg
      viewBox={`0 0 ${vw} ${vh}`}
      width={width}
      height={height}
      {...a11y}
      data-illustration={name}
      className={cn("h-auto max-w-full shrink-0 text-foreground", className)}
    >
      {variant !== "shaded" ? (
        <g
          data-ink={variant === "auto" ? "" : undefined}
          fill="none"
          stroke="currentColor"
          strokeWidth={lw}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {scene.draw(lw)}
        </g>
      ) : null}
      {variant !== "ink" ? (
        <g data-shaded={variant === "auto" ? "" : undefined}>
          <ShadedSceneArt scene={SHADED_SCENES[name]!} viewBox={scene.viewBox} id={id} />
        </g>
      ) : null}
    </svg>
  );
}
