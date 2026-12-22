import { cardFits, initialOf, type CardCode, type IdCardFace, type TextFit } from "@/lib/id-cards";
import { cn } from "@/lib/utils";

/**
 * The two sides of an ID card (docs/design/id-card/cards.png), drawn on a 340 x 539 grid that
 * scales with the card's own width. The colours are the card's, not the theme's: it looks the
 * same in dark mode and on paper.
 */

/** Grid units to the card's own width. */
const u = (n: number) => `${Math.round((n / 3.4) * 1000) / 1000}cqw`;
const INK = "#0a0a0a";
const MUTED = "#52525b";
const RULE = "#e4e4e7";

function clamp(fit: TextFit, lineHeight = 1.15): React.CSSProperties {
  return {
    fontSize: u(fit.size),
    lineHeight,
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: fit.lines,
    overflow: "hidden",
    overflowWrap: "anywhere",
  };
}

/** The scan code, with the white edge every reader needs. */
export function ScanCode({ code, className }: { code: CardCode; className?: string }) {
  return (
    <svg
      viewBox={`-1 -1 ${code.size + 2} ${code.size + 2}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="Code to check this card"
      data-testid="id-card-code"
      className={cn("block size-full bg-white", className)}
    >
      <path d={code.path} fill={INK} />
    </svg>
  );
}

function Shell({ children, side }: { children: React.ReactNode; side: "front" | "back" }) {
  return (
    <div className="w-full" style={{ containerType: "inline-size" }}>
      <div
        data-testid={`id-card-${side}`}
        className="relative overflow-hidden bg-white shadow-[0_2px_4px_rgb(10_10_10/0.05),0_24px_48px_-16px_rgb(10_10_10/0.24)]"
        style={{ height: u(539), borderRadius: u(22), border: `1px solid ${RULE}`, color: INK }}
      >
        {children}
      </div>
    </div>
  );
}

/** Where a lanyard goes through. */
function Slot({ background }: { background: string }) {
  return (
    <span
      aria-hidden
      className="absolute left-1/2 -translate-x-1/2"
      style={{ top: u(14), width: u(58), height: u(10), borderRadius: u(9), background }}
    />
  );
}

export function CompanyMark({
  face,
  size,
  background = "#ffffff",
  color,
}: {
  face: Pick<IdCardFace, "companyName" | "logo">;
  size: string;
  background?: string;
  color: string;
}) {
  return (
    <span
      aria-hidden
      className="grid shrink-0 place-items-center overflow-hidden font-display font-bold"
      style={{
        width: size,
        height: size,
        borderRadius: `calc(${size} * 0.28)`,
        fontSize: `calc(${size} * 0.57)`,
        background: face.logo ? "#ffffff" : background,
        color,
      }}
    >
      {face.logo ? (
        // eslint-disable-next-line @next/next/no-img-element -- a data address, also shown offline
        <img src={face.logo} alt="" className="size-full object-contain" />
      ) : (
        initialOf(face.companyName)
      )}
    </span>
  );
}

export function IdCardFront({ face }: { face: IdCardFace }) {
  const light = face.ink.toUpperCase() === "#FFFFFF";
  const label: React.CSSProperties = { fontSize: u(12), lineHeight: 1.4, color: MUTED };
  const dots = light ? "rgb(255 255 255 / 0.13)" : "rgb(10 10 10 / 0.1)";
  return (
    <Shell side="front">
      <div
        className="absolute inset-x-0 top-0"
        style={{
          height: u(196),
          backgroundColor: face.main,
          color: face.ink,
          backgroundImage: `radial-gradient(${dots} ${u(1.5)}, transparent ${u(1.6)})`,
          backgroundSize: `${u(14)} ${u(14)}`,
        }}
      >
        <Slot background={light ? "rgb(255 255 255 / 0.28)" : "rgb(10 10 10 / 0.2)"} />
        <div
          className="absolute inset-x-0 flex items-center justify-center"
          style={{ top: u(36), height: u(50), gap: u(10), padding: `0 ${u(20)}` }}
        >
          {/* On a light main colour the letter takes the ink, so it reads on its white square. */}
          <CompanyMark
            face={face}
            size={u(28)}
            color={face.ink.toUpperCase() === "#FFFFFF" ? face.main : face.ink}
          />
          <span
            className="font-display font-bold"
            style={{ ...clamp(cardFits.company(face.companyName)), letterSpacing: "-0.02em" }}
          >
            {face.companyName}
          </span>
        </div>
      </div>
      <div
        className="absolute left-1/2 -translate-x-1/2 overflow-hidden"
        style={{
          top: u(96),
          width: u(172),
          height: u(172),
          borderRadius: u(24),
          border: `${u(5)} solid #ffffff`,
          background: "#e9e9ec",
          boxShadow: "0 6px 16px rgb(10 10 10 / 0.14)",
        }}
      >
        {face.photo ? (
          // eslint-disable-next-line @next/next/no-img-element -- a data address, also shown offline
          <img
            src={face.photo}
            alt={`${face.fullName}'s picture`}
            className="size-full object-cover"
          />
        ) : null}
      </div>
      <div
        className="absolute flex flex-col items-center justify-center text-center"
        style={{ left: u(18), right: u(18), top: u(272), height: u(118), gap: u(4) }}
      >
        <p
          className="m-0 font-display font-bold"
          style={{ ...clamp(cardFits.name(face.fullName)), letterSpacing: "-0.02em" }}
        >
          {face.fullName}
        </p>
        <p className="m-0" style={{ ...clamp(cardFits.job(face.jobTitle), 1.3), color: MUTED }}>
          {face.jobTitle}
        </p>
      </div>
      <div
        className="absolute flex items-end justify-between"
        style={{
          left: u(24),
          right: u(24),
          bottom: u(20),
          height: u(122),
          borderTop: `1px solid ${RULE}`,
          gap: u(12),
        }}
      >
        <dl className="m-0 min-w-0 flex-1" style={{ maxWidth: u(182) }}>
          <dt style={label}>Staff ID</dt>
          <dd
            className="m-0 font-display font-bold"
            style={{ ...clamp(cardFits.staffId(face.staffId), 1.2), marginBottom: u(7) }}
          >
            {face.staffId}
          </dd>
          {face.department ? (
            <>
              <dt style={label}>Department</dt>
              <dd
                className="m-0 font-semibold"
                style={clamp(cardFits.department(face.department), 1.25)}
              >
                {face.department}
              </dd>
            </>
          ) : null}
        </dl>
        <div className="shrink-0" style={{ width: u(100), height: u(100) }}>
          {face.code ? <ScanCode code={face.code} /> : null}
        </div>
      </div>
    </Shell>
  );
}

export function IdCardBack({ face }: { face: IdCardFace }) {
  const small: React.CSSProperties = { fontSize: u(12), lineHeight: 1.4, color: MUTED };
  const rule: React.CSSProperties = {
    borderTop: `1px solid ${RULE}`,
    paddingTop: u(10),
    marginTop: u(10),
  };
  return (
    <Shell side="back">
      <Slot background={RULE} />
      <div
        className="absolute inset-0 flex flex-col text-center"
        style={{ padding: `${u(36)} ${u(26)} ${u(12)}` }}
      >
        <div className="mx-auto shrink-0" style={{ width: u(180), height: u(180) }}>
          {face.code ? <ScanCode code={face.code} /> : null}
        </div>
        <p
          className="m-0 font-display font-bold"
          style={{ fontSize: u(20), lineHeight: 1.15, marginTop: u(12) }}
        >
          Scan to check this card
        </p>
        <p
          className="m-0"
          style={{ ...small, ...clamp({ size: 12, lines: 3 }, 1.4), marginTop: u(4) }}
        >
          It shows if {face.fullName} still works at {face.companyName} today.
        </p>
        {face.code ? (
          <p
            className="m-0 font-semibold"
            style={{ fontSize: u(11), lineHeight: 1.4, marginTop: u(3) }}
          >
            Opens {face.code.host}
          </p>
        ) : null}
        <dl className="m-0 flex text-left" style={rule}>
          {[
            ["Issued", face.issued],
            ["Valid until", face.validUntil],
          ].map(([term, value]) => (
            <div key={term} className="flex-1">
              <dt style={small}>{term}</dt>
              <dd className="m-0 font-semibold" style={{ fontSize: u(14), lineHeight: 1.4 }}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <div className="text-left" style={rule}>
          <p className="m-0 font-semibold" style={{ ...small, color: INK }}>
            If found, please return to
          </p>
          <p className="m-0" style={{ ...small, ...clamp({ size: 12, lines: 3 }, 1.4) }}>
            {face.address ?? face.companyName}
          </p>
          {face.phone ? (
            <p className="m-0" style={small}>
              {face.phone}
            </p>
          ) : null}
        </div>
        <p className="m-0 mt-auto" style={{ fontSize: u(11), lineHeight: 1.4, color: "#71717a" }}>
          Made with Metalira Ops
        </p>
      </div>
    </Shell>
  );
}
