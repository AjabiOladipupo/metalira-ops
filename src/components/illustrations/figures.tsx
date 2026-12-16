import { cn } from "@/lib/utils";

/**
 * Shaded 3D figures (owner, 16 Dec 2026, slice LP.1: "Shaded 3D figures"; slice LP.2: they replace
 * the flat ink scenes in the app's empty states and onboarding screens). Original drawings in the
 * Open Peeps spirit, made in code for Metalira: Nigerian workers and managers in workwear.
 * Nothing is copied or downloaded.
 *
 * Volume comes from grey gradients (`--fig-*` in src/app/effects.css). Clothing is mixed from fg
 * and bg, so it inverts with the page in dark mode; skin is a fixed dark warm-neutral in both
 * themes, with face lines near-black on light and the light ink on dark. DiceBear worker avatars
 * are unchanged.
 */
export type FigureRole = "guard" | "cleaner" | "supervisor" | "rider" | "manager";

export const FIGURE_ROLES: readonly FigureRole[] = [
  "guard",
  "cleaner",
  "supervisor",
  "rider",
  "manager",
] as const;

const INK = "var(--fig-ink)";
const LINE = {
  stroke: INK,
  strokeWidth: 2,
  strokeLinejoin: "round",
  strokeLinecap: "round",
} as const;

type Fill = "skin" | "light" | "mid" | "dark";

function Stop({ offset, colour, opacity }: { offset: string; colour: string; opacity?: number }) {
  return <stop offset={offset} style={{ stopColor: colour, stopOpacity: opacity ?? 1 }} />;
}

/** One set of gradients per figure: ids are unique per figure on the page. */
export function FigureDefs({ id }: { id: string }) {
  const pair = (name: Fill | "head", hi: string, lo: string) =>
    name === "head" ? (
      <radialGradient key={name} id={`${id}-${name}`} cx="0.36" cy="0.32" r="0.78">
        <Stop offset="0" colour={hi} />
        <Stop offset="1" colour={lo} />
      </radialGradient>
    ) : (
      <linearGradient key={name} id={`${id}-${name}`} x1="0" y1="0" x2="1" y2="0.35">
        <Stop offset="0" colour={hi} />
        <Stop offset="1" colour={lo} />
      </linearGradient>
    );
  return (
    <defs>
      {pair("head", "var(--fig-skin-hi)", "var(--fig-skin-lo)")}
      {pair("skin", "var(--fig-skin-hi)", "var(--fig-skin-lo)")}
      {pair("light", "var(--fig-light-hi)", "var(--fig-light-lo)")}
      {pair("mid", "var(--fig-mid-hi)", "var(--fig-mid-lo)")}
      {pair("dark", "var(--fig-dark-hi)", "var(--fig-dark-lo)")}
      <radialGradient id={`${id}-ground`} cx="0.5" cy="0.5" r="0.5">
        <Stop offset="0" colour="var(--fig-ink)" opacity={0.28} />
        <Stop offset="1" colour="var(--fig-ink)" opacity={0} />
      </radialGradient>
    </defs>
  );
}

function Face() {
  return (
    <g {...LINE} stroke="var(--fig-face)" fill="none">
      <path d="M50 42.5 Q54 40.5 57 42" />
      <path d="M64 42 Q67 40.5 70.5 42.5" />
      <circle cx="54" cy="47" r="1.6" fill="var(--fig-face)" stroke="none" />
      <circle cx="67" cy="47" r="1.6" fill="var(--fig-face)" stroke="none" />
      <path d="M61 50 Q63.5 54.5 60 55.5" strokeWidth={1.6} />
      <path d="M55 59.5 Q61 63.5 67 59.5" />
    </g>
  );
}

/** The head with a soft highlight, before any hair or headwear. */
function Head({ id, ears = true }: { id: string; ears?: boolean }) {
  return (
    <g>
      <path d="M53 60 L53 75 L67 75 L67 60 Z" fill={`url(#${id}-skin)`} {...LINE} />
      {ears ? (
        <>
          <ellipse cx="43" cy="48" rx="3.6" ry="5" fill={`url(#${id}-skin)`} {...LINE} />
          <ellipse cx="77" cy="48" rx="3.6" ry="5" fill={`url(#${id}-skin)`} {...LINE} />
        </>
      ) : null}
      <ellipse cx="60" cy="46" rx="17" ry="19" fill={`url(#${id}-head)`} {...LINE} />
      <ellipse cx="53" cy="37" rx="6" ry="3.6" fill="var(--fig-skin-sheen)" opacity={0.22} />
      <Face />
    </g>
  );
}

function Body({
  id,
  shirt,
  sleeves = shirt,
  legs = "trousers",
  hands = true,
}: {
  id: string;
  shirt: Fill;
  sleeves?: Fill;
  legs?: "trousers" | "skirt";
  hands?: boolean;
}) {
  return (
    <g>
      {legs === "trousers" ? (
        <path
          d="M36 136 L84 136 L82 218 L64 218 L60 156 L56 218 L38 218 Z"
          fill={`url(#${id}-dark)`}
          {...LINE}
        />
      ) : (
        <>
          <path d="M45 182 L45 218 L55 218 L55 182 Z" fill={`url(#${id}-skin)`} {...LINE} />
          <path d="M65 182 L65 218 L75 218 L75 182 Z" fill={`url(#${id}-skin)`} {...LINE} />
          <path d="M36 136 L84 136 L90 188 L30 188 Z" fill={`url(#${id}-dark)`} {...LINE} />
        </>
      )}
      <path
        d="M36 216 C36 210 56 210 57 216 L58 225 L33 225 C32 220 34 217 36 216 Z"
        fill={`url(#${id}-dark)`}
        {...LINE}
      />
      <path
        d="M63 216 C64 210 84 210 84 216 C86 217 88 220 87 225 L62 225 Z"
        fill={`url(#${id}-dark)`}
        {...LINE}
      />
      <path
        d="M36 76 C44 70 76 70 84 76 L88 140 C72 146 48 146 32 140 Z"
        fill={`url(#${id}-${shirt})`}
        {...LINE}
      />
      <path
        d="M37 78 C27 92 24 118 26 140 L35 140 C35 120 38 102 43 90 Z"
        fill={`url(#${id}-${sleeves})`}
        {...LINE}
      />
      <path
        d="M83 78 C93 92 96 118 94 140 L85 140 C85 120 82 102 77 90 Z"
        fill={`url(#${id}-${sleeves})`}
        {...LINE}
      />
      {hands ? (
        <>
          <circle cx="30.5" cy="145" r="6" fill={`url(#${id}-skin)`} {...LINE} />
          <circle cx="89.5" cy="145" r="6" fill={`url(#${id}-skin)`} {...LINE} />
        </>
      ) : null}
    </g>
  );
}

function Guard({ id }: { id: string }) {
  return (
    <g>
      <Body id={id} shirt="mid" />
      {/* Epaulettes, radio and a badge. */}
      <path d="M38 76 L50 74" {...LINE} strokeWidth={3} />
      <path d="M70 74 L82 76" {...LINE} strokeWidth={3} />
      <rect x="43" y="90" width="9" height="15" rx="2" fill={`url(#${id}-dark)`} {...LINE} />
      <path d="M46 90 L46 83" {...LINE} />
      <path
        d="M70 92 L78 92 L78 99 Q74 104 70 99 Z"
        fill={`url(#${id}-light)`}
        {...LINE}
        strokeWidth={1.6}
      />
      <path d="M60 78 L60 136" {...LINE} strokeWidth={1.4} />
      <path d="M36 137 L84 137" {...LINE} strokeWidth={3} />
      <Head id={id} />
      {/* Peaked cap. */}
      <path d="M41 37 C41 20 79 20 79 37 Z" fill={`url(#${id}-dark)`} {...LINE} />
      <path d="M39 37 Q60 45 83 37 L85 41 Q60 51 37 41 Z" fill={`url(#${id}-dark)`} {...LINE} />
      <circle cx="60" cy="30" r="3.2" fill={`url(#${id}-light)`} {...LINE} strokeWidth={1.4} />
    </g>
  );
}

function Cleaner({ id }: { id: string }) {
  return (
    <g>
      {/* Mop, behind the hand that holds it. */}
      <path d="M93 64 L99 224" {...LINE} strokeWidth={3.2} />
      <path d="M86 222 L112 222 L110 234 L88 234 Z" fill={`url(#${id}-light)`} {...LINE} />
      <path d="M93 226 L93 233 M99 226 L99 233 M105 226 L105 233" {...LINE} strokeWidth={1.4} />
      <Body id={id} shirt="mid" />
      {/* Apron with a pocket. */}
      <path
        d="M45 82 L75 82 L77 104 L83 172 L37 172 L43 104 Z"
        fill={`url(#${id}-light)`}
        {...LINE}
      />
      <path d="M45 82 L50 74 M75 82 L70 74" {...LINE} strokeWidth={1.6} />
      <path d="M43 104 L77 104" {...LINE} strokeWidth={1.6} />
      <rect x="50" y="128" width="20" height="16" rx="2" fill="none" {...LINE} strokeWidth={1.6} />
      <circle cx="89.5" cy="145" r="6" fill={`url(#${id}-skin)`} {...LINE} />
      <Head id={id} ears={false} />
      {/* Head wrap with a knot. */}
      <path d="M40 46 C36 20 84 20 80 46 C75 33 45 33 40 46 Z" fill={`url(#${id}-mid)`} {...LINE} />
      <path d="M48 31 Q60 27 72 31" {...LINE} strokeWidth={1.4} fill="none" />
      <ellipse cx="72" cy="24" rx="7" ry="5" fill={`url(#${id}-mid)`} {...LINE} />
    </g>
  );
}

function Supervisor({ id }: { id: string }) {
  return (
    <g>
      <Body id={id} shirt="light" />
      {/* Hi-vis vest with reflective bands. */}
      <path d="M37 78 L54 76 L56 142 L33 140 Z" fill={`url(#${id}-mid)`} {...LINE} />
      <path d="M83 78 L66 76 L64 142 L87 140 Z" fill={`url(#${id}-mid)`} {...LINE} />
      <path d="M35 108 L55 109 L55 115 L35 114 Z" fill="var(--fig-light-hi)" {...LINE} />
      <path d="M65 109 L85 108 L85 114 L65 115 Z" fill="var(--fig-light-hi)" {...LINE} />
      <path d="M34 124 L55 125 L55 131 L34 130 Z" fill="var(--fig-light-hi)" {...LINE} />
      <path d="M65 125 L86 124 L86 130 L65 131 Z" fill="var(--fig-light-hi)" {...LINE} />
      {/* Clipboard. */}
      <g transform="rotate(-10 24 128)">
        <rect x="12" y="112" width="24" height="31" rx="3" fill={`url(#${id}-light)`} {...LINE} />
        <rect x="19" y="109" width="10" height="6" rx="2" fill={`url(#${id}-dark)`} {...LINE} />
        <path d="M17 122 L31 122 M17 128 L31 128 M17 134 L26 134" {...LINE} strokeWidth={1.4} />
      </g>
      <circle cx="30.5" cy="145" r="6" fill={`url(#${id}-skin)`} {...LINE} />
      <Head id={id} />
      {/* Hard hat. */}
      <path d="M40 37 C40 15 80 15 80 37 Z" fill={`url(#${id}-light)`} {...LINE} />
      <path d="M60 18 L60 36" {...LINE} strokeWidth={1.6} />
      <ellipse cx="60" cy="38" rx="25" ry="4.2" fill={`url(#${id}-light)`} {...LINE} />
    </g>
  );
}

function Rider({ id }: { id: string }) {
  return (
    <g>
      <Body id={id} shirt="mid" sleeves="mid" hands={false} />
      <path d="M60 76 L60 136" {...LINE} strokeWidth={1.4} />
      <path d="M50 74 L60 86 L70 74" fill="none" {...LINE} strokeWidth={1.6} />
      {/* Parcel. */}
      <rect x="39" y="112" width="42" height="32" rx="3" fill={`url(#${id}-light)`} {...LINE} />
      <path d="M60 112 L60 144 M39 124 L81 124" {...LINE} strokeWidth={1.4} />
      <circle cx="37" cy="134" r="6" fill={`url(#${id}-skin)`} {...LINE} />
      <circle cx="83" cy="134" r="6" fill={`url(#${id}-skin)`} {...LINE} />
      <Head id={id} ears={false} />
      {/* Helmet with the visor up and a chin strap. */}
      <path
        d="M37 54 C31 14 89 14 83 54 L78 54 C79 34 41 34 42 54 Z"
        fill={`url(#${id}-dark)`}
        {...LINE}
      />
      <path
        d="M41 34 C46 22 74 22 79 34 L77 40 C70 33 50 33 43 40 Z"
        fill={`url(#${id}-light)`}
        {...LINE}
      />
      <path d="M42 54 Q60 70 78 54" fill="none" {...LINE} strokeWidth={1.4} />
    </g>
  );
}

function Manager({ id }: { id: string }) {
  return (
    <g>
      <Body id={id} shirt="light" sleeves="dark" legs="skirt" />
      {/* Blazer over the shirt, with lapels. */}
      <path d="M37 78 L52 76 L58 142 L33 140 Z" fill={`url(#${id}-dark)`} {...LINE} />
      <path d="M83 78 L68 76 L62 142 L87 140 Z" fill={`url(#${id}-dark)`} {...LINE} />
      <path d="M52 76 L57 100 L48 92 Z" fill={`url(#${id}-mid)`} {...LINE} strokeWidth={1.4} />
      <path d="M68 76 L63 100 L72 92 Z" fill={`url(#${id}-mid)`} {...LINE} strokeWidth={1.4} />
      {/* Tablet. */}
      <g transform="rotate(8 26 126)">
        <rect x="13" y="108" width="25" height="34" rx="3.5" fill={`url(#${id}-dark)`} {...LINE} />
        <rect x="16.5" y="112" width="18" height="25" rx="1.5" fill="var(--fig-light-hi)" />
        <path d="M19 130 L22 124 L26 127 L31 118" fill="none" {...LINE} strokeWidth={1.4} />
      </g>
      <circle cx="30.5" cy="145" r="6" fill={`url(#${id}-skin)`} {...LINE} />
      <Head id={id} />
      <circle cx="43" cy="56" r="2" fill={`url(#${id}-light)`} {...LINE} strokeWidth={1.2} />
      <circle cx="77" cy="56" r="2" fill={`url(#${id}-light)`} {...LINE} strokeWidth={1.2} />
      {/* Gele (head tie). */}
      <path
        d="M38 42 C28 12 56 4 61 16 C66 2 94 10 82 42 C73 31 47 31 38 42 Z"
        fill={`url(#${id}-mid)`}
        {...LINE}
      />
      <path
        d="M46 30 Q56 16 61 16 M74 30 Q70 18 61 16 M52 35 Q60 26 68 35"
        fill="none"
        {...LINE}
        strokeWidth={1.4}
      />
    </g>
  );
}

export const FIGURE_DRAW: Record<FigureRole, (props: { id: string }) => React.ReactElement> = {
  guard: Guard,
  cleaner: Cleaner,
  supervisor: Supervisor,
  rider: Rider,
  manager: Manager,
};

/** One shaded figure on a soft ground shadow (120 × 240). Decorative: always aria-hidden. */
export function ShadedFigure({
  role,
  id,
  className,
}: {
  role: FigureRole;
  /** Unique on the page: prefixes the figure's gradient ids. */
  id: string;
  className?: string;
}) {
  const Draw = FIGURE_DRAW[role];
  return (
    <svg
      viewBox="0 0 120 240"
      aria-hidden="true"
      focusable="false"
      data-figure={role}
      className={cn("block h-auto w-full overflow-visible", className)}
    >
      <FigureDefs id={id} />
      <ellipse cx="60" cy="226" rx="40" ry="7" fill={`url(#${id}-ground)`} />
      <Draw id={id} />
    </svg>
  );
}
