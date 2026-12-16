import { type FigureRole, ShadedFigure } from "./figures";
import { SampleDashboard } from "./sample-dashboard";

/**
 * Hero art (slice LP.1): the sample dashboard floats at an angle behind five shaded figures, each
 * on its own layer. With a mouse and no reduced-motion preference the layers move by their depth
 * (`--d`) with the pointer and the scroll (src/components/marketing/effects.tsx); otherwise they
 * stand still. Back row first in the DOM so the front row overlaps it.
 */
const CREW: {
  role: FigureRole;
  left: string;
  bottom: string;
  width: string;
  depth: number;
  delay: string;
}[] = [
  { role: "cleaner", left: "1%", bottom: "5%", width: "21%", depth: 12, delay: "-1.2s" },
  { role: "rider", left: "59%", bottom: "6%", width: "21%", depth: 12, delay: "-3.4s" },
  { role: "guard", left: "15%", bottom: "0%", width: "24%", depth: 24, delay: "-0.4s" },
  { role: "manager", left: "73%", bottom: "0%", width: "24%", depth: 22, delay: "-2.2s" },
  { role: "supervisor", left: "38%", bottom: "-2%", width: "25%", depth: 30, delay: "-4.1s" },
];

export function HeroStage() {
  return (
    <div
      data-parallax
      data-play
      data-testid="hero-stage"
      className="hero-stage mx-auto aspect-square w-full max-w-[560px]"
    >
      <div
        aria-hidden="true"
        className="hero-layer blob inset-[8%_0_auto_auto] size-[70%]"
        style={{ "--d": 6 } as React.CSSProperties}
      />
      <div
        className="hero-layer top-[1%] right-0 w-[84%]"
        style={{ "--d": 10 } as React.CSSProperties}
      >
        <div className="hero-panel">
          <SampleDashboard floating />
        </div>
      </div>
      {CREW.map((person) => (
        <div
          key={person.role}
          aria-hidden="true"
          className="hero-layer"
          style={
            {
              left: person.left,
              bottom: person.bottom,
              width: person.width,
              "--d": person.depth,
            } as React.CSSProperties
          }
        >
          <div className="figure-bob" style={{ "--delay": person.delay } as React.CSSProperties}>
            <ShadedFigure role={person.role} id={`hero-${person.role}`} />
          </div>
        </div>
      ))}
    </div>
  );
}
