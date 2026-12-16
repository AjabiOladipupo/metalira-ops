import { FIGURE_DRAW, FigureDefs, type FigureRole } from "./figures";

/**
 * The shaded version of every scene (slice LP.2, owner, 16 Dec 2026: the shaded 3D figures
 * replace the flat ink scenes in the app's empty states and onboarding screens). Each scene is
 * one to four of the kit's figures standing on their ground shadows, plus a glass speech bubble
 * with one grey icon where the ink scene had one. Drawn in the ink scene's own viewBox, so
 * `<Illustration>` keeps its size and slot. Grey only: no signal, no hex outside the skin tokens.
 */
export type BubbleIcon =
  | "building"
  | "calendar"
  | "cards"
  | "chart"
  | "clock"
  | "cloud-off"
  | "doc"
  | "envelope"
  | "id-card"
  | "naira"
  | "pin"
  | "question"
  | "sun"
  | "tick";

export type ShadedScene = {
  /** Figures left to right; `h` is the figure's height in viewBox units, `x` its left edge. */
  figures: readonly { role: FigureRole; x: number; h: number }[];
  /** Speech bubble: left, top, size (viewBox units) and which side its tail is on. */
  bubble?: { icon: BubbleIcon; x: number; y: number; size: number; tail?: "left" | "right" };
};

// Shared layouts for the slot shapes: 160 × 160 (empty, onboarding), 140 × 120 (worker app),
// 200 × 160 (landing roles) and 480 × 320 (the old landing hero).
const one = (role: FigureRole, icon: BubbleIcon): ShadedScene => ({
  figures: [{ role, x: 26, h: 152 }],
  bubble: { icon, x: 100, y: 10, size: 46 },
});
const two = (a: FigureRole, b: FigureRole, icon: BubbleIcon): ShadedScene => ({
  figures: [
    { role: a, x: 6, h: 146 },
    { role: b, x: 62, h: 146 },
  ],
  bubble: { icon, x: 116, y: 6, size: 40 },
});
const worker = (role: FigureRole, icon: BubbleIcon): ShadedScene => ({
  figures: [{ role, x: 16, h: 116 }],
  bubble: { icon, x: 84, y: 8, size: 42 },
});
const role = (who: FigureRole, icon: BubbleIcon): ShadedScene => ({
  figures: [{ role: who, x: 46, h: 152 }],
  bubble: { icon, x: 122, y: 12, size: 48 },
});

export const SHADED_SCENES: Record<string, ShadedScene> = {
  welcome: two("manager", "supervisor", "building"),
  "import-people": one("manager", "cards"),
  "no-approvals": one("manager", "tick"),
  "clock-in": worker("guard", "clock"),
  "worker-profile": worker("cleaner", "id-card"),
  "inbox-empty": worker("rider", "envelope"),
  "no-clients": one("supervisor", "pin"),
  "roster-empty": one("supervisor", "calendar"),
  "all-covered": {
    figures: [
      { role: "guard", x: 0, h: 118 },
      { role: "cleaner", x: 48, h: 118 },
      { role: "rider", x: 100, h: 118 },
    ],
    bubble: { icon: "tick", x: 62, y: 0, size: 34 },
  },
  offline: one("rider", "cloud-off"),
  "leave-empty": one("manager", "calendar"),
  "leave-approved": one("cleaner", "sun"),
  "payroll-ready": one("manager", "naira"),
  "payslip-empty": worker("supervisor", "doc"),
  "no-invoices": one("manager", "envelope"),
  "all-collected": one("manager", "tick"),
  "no-projects": two("supervisor", "manager", "chart"),
  "not-found": one("guard", "question"),
  "hero-crew": {
    figures: [
      { role: "guard", x: 4, h: 300 },
      { role: "cleaner", x: 116, h: 300 },
      { role: "supervisor", x: 226, h: 300 },
      { role: "rider", x: 330, h: 300 },
    ],
  },
  "role-owner": role("manager", "chart"),
  "role-hr": role("manager", "cards"),
  "role-finance": role("manager", "naira"),
  "role-operations": role("supervisor", "pin"),
  "role-worker": role("supervisor", "clock"),
  "role-freelancer": role("manager", "doc"),
  "lira-chat": role("manager", "tick"),
};

const ICON_LINE = {
  fill: "none",
  stroke: "var(--fig-ink)",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

/** Icons are drawn around (0, 0), about 20 units across. */
function Icon({ icon, id }: { icon: BubbleIcon; id: string }) {
  const solid = { fill: `url(#${id}-mid)` };
  switch (icon) {
    case "building":
      return (
        <g {...ICON_LINE}>
          <rect x={-7} y={-9} width={14} height={18} rx={1.5} {...solid} />
          <path d="M-3 -5 H-2 M2 -5 H3 M-3 -1 H-2 M2 -1 H3 M-1.5 9 V5 H1.5 V9" />
        </g>
      );
    case "calendar":
      return (
        <g {...ICON_LINE}>
          <rect x={-9} y={-7} width={18} height={16} rx={2} {...solid} />
          <path d="M-9 -2 H9 M-4 -10 V-5 M4 -10 V-5 M-4 3 H-3 M1 3 H2" />
        </g>
      );
    case "cards":
      return (
        <g {...ICON_LINE}>
          <rect x={-9} y={-4} width={14} height={11} rx={2} {...solid} />
          <rect x={-4} y={-9} width={14} height={11} rx={2} fill="var(--fig-light-hi)" />
          <path d="M-1 -5 H6 M-1 -2 H4" />
        </g>
      );
    case "chart":
      return (
        <g {...ICON_LINE}>
          <path d="M-9 8 H9 M-6 4 L-1 -1 L2 2 L8 -6 M4 -6 H8 V-2" />
        </g>
      );
    case "clock":
      return (
        <g {...ICON_LINE}>
          <circle r={9} {...solid} />
          <path d="M0 -5 V0 L4 3" />
        </g>
      );
    case "cloud-off":
      return (
        <g {...ICON_LINE}>
          <path
            d="M-7 6 H6 A4.5 4.5 0 0 0 5.5 -3 A6 6 0 0 0 -5.5 -1.5 A3.8 3.8 0 0 0 -7 6 Z"
            {...solid}
          />
          <path d="M-9 -8 L9 9" />
        </g>
      );
    case "doc":
      return (
        <g {...ICON_LINE}>
          <path d="M-6 -9 H3 L7 -5 V9 H-6 Z" fill="var(--fig-light-hi)" />
          <path d="M-3 -3 H3 M-3 1 H4 M-3 5 H2" />
        </g>
      );
    case "envelope":
      return (
        <g {...ICON_LINE}>
          <rect x={-9} y={-6} width={18} height={12} rx={2} {...solid} />
          <path d="M-9 -5 L0 2 L9 -5" />
        </g>
      );
    case "id-card":
      return (
        <g {...ICON_LINE}>
          <rect x={-10} y={-7} width={20} height={14} rx={2} fill="var(--fig-light-hi)" />
          <circle cx={-4} cy={-1.5} r={2.5} {...solid} />
          <path d="M-8 5 Q-4 1 0 5 M3 -2 H8 M3 2 H7" />
        </g>
      );
    case "naira":
      return (
        <g {...ICON_LINE}>
          <path d="M-5 8 V-8 L5 8 V-8 M-8 -2 H8 M-8 2 H8" />
        </g>
      );
    case "pin":
      return (
        <g {...ICON_LINE}>
          <path d="M0 10 C-5 4 -8 0 -8 -3 A8 8 0 0 1 8 -3 C8 0 5 4 0 10 Z" {...solid} />
          <circle cy={-3} r={2.8} fill="var(--fig-light-hi)" />
        </g>
      );
    case "question":
      return (
        <g {...ICON_LINE}>
          <path d="M-4.5 -4 A4.5 4.5 0 1 1 1.5 0.2 C0 1 0 2 0 4" />
          <circle cy={8.2} r={1.2} fill="var(--fig-ink)" stroke="none" />
        </g>
      );
    case "sun":
      return (
        <g {...ICON_LINE}>
          <circle r={4.5} {...solid} />
          <path d="M0 -10 V-7.5 M0 7.5 V10 M-10 0 H-7.5 M7.5 0 H10 M-7 -7 L-5.3 -5.3 M5.3 5.3 L7 7 M-7 7 L-5.3 5.3 M5.3 -5.3 L7 -7" />
        </g>
      );
    case "tick":
      return (
        <g {...ICON_LINE} strokeWidth={2.6}>
          <path d="M-7 0 L-2 5 L8 -6" />
        </g>
      );
  }
}

/** A rounded glass bubble, 40 × 34 plus its tail, drawn at `size` wide. */
function Bubble({ bubble, id }: { bubble: NonNullable<ShadedScene["bubble"]>; id: string }) {
  const s = bubble.size / 40;
  const tailRight = bubble.tail === "right";
  const body =
    "M6 0 H34 A6 6 0 0 1 40 6 V28 A6 6 0 0 1 34 34 H16 L8 41 L10 34 H6 A6 6 0 0 1 0 28 V6 A6 6 0 0 1 6 0 Z";
  return (
    <g transform={`translate(${bubble.x} ${bubble.y}) scale(${s})`}>
      <g transform={tailRight ? "translate(40 0) scale(-1 1)" : undefined}>
        <path d={body} transform="translate(1.5 2.5)" fill="var(--fig-ink)" opacity={0.12} />
        <path
          d={body}
          fill={`url(#${id}-light)`}
          stroke="var(--fig-ink)"
          strokeWidth={1.6 / s}
          strokeLinejoin="round"
        />
      </g>
      <g transform="translate(20 17) scale(0.95)">
        <Icon icon={bubble.icon} id={id} />
      </g>
    </g>
  );
}

/**
 * Draws a shaded scene inside an <svg> of the scene's viewBox. `id` must be unique on the page:
 * it prefixes the gradient ids (React's useId in <Illustration>).
 */
export function ShadedSceneArt({
  scene,
  viewBox,
  id,
}: {
  scene: ShadedScene;
  viewBox: readonly [number, number];
  id: string;
}) {
  const ground = viewBox[1] - 2;
  return (
    <>
      <FigureDefs id={id} />
      {scene.figures.map((figure, i) => {
        const s = figure.h / 240;
        const Draw = FIGURE_DRAW[figure.role];
        return (
          <g key={i} transform={`translate(${figure.x} ${ground - figure.h}) scale(${s})`}>
            <ellipse cx={60} cy={226} rx={40} ry={7} fill={`url(#${id}-ground)`} />
            <Draw id={id} />
          </g>
        );
      })}
      {scene.bubble ? <Bubble bubble={scene.bubble} id={id} /> : null}
    </>
  );
}
