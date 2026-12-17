import type { CSSProperties } from "react";

import { pdfTheme, type DocumentStyle } from "@/lib/pdf-theme";

/**
 * Slice PDF.1: an HTML likeness of a sample invoice in a PDF style and colours, drawn from the
 * same theme the PDFs use (src/lib/pdf-theme.ts, src/server/pdf/theme.tsx). Sizes are in A4
 * points scaled to the box's width (container query units), so the thumbnail and the large preview
 * are the same drawing. The real PDF is one click away ("Open a sample invoice").
 */

/** A4 points to the box's width (595 points across). */
const u = (pt: number) => `calc(${pt} * 100cqw / 595)`;

const DISPLAY = "var(--font-display), ui-sans-serif, system-ui, sans-serif";

const ROWS = [
  [
    "Guard · Day shifts · Sample site",
    "22 approved shifts",
    "22",
    "₦12,500.00 / shift",
    "₦275,000.00",
  ],
  [
    "Guard · Night shifts · Sample site",
    "20 approved shifts",
    "20",
    "₦15,000.00 / shift",
    "₦300,000.00",
  ],
  ["Guard · Night overtime · Sample site", "12 h overtime", "12 h", "₦1,875.00 / h", "₦22,500.00"],
] as const;

export function DocumentPreview({
  choice,
  companyName,
  label,
}: {
  choice: DocumentStyle;
  companyName: string;
  /** Read out for the large preview; a thumbnail is hidden from screen readers. */
  label?: string;
}) {
  const t = pdfTheme(choice);
  const bold = t.style === "bold";
  const minimal = t.style === "minimal";
  const display = t.style === "classic" ? "inherit" : DISPLAY;
  const labelStyle: CSSProperties = {
    fontSize: u(minimal ? 7 : 8),
    fontWeight: 600,
    letterSpacing: u(minimal ? 0.7 : 0.6),
    textTransform: "uppercase",
    color: minimal ? t.faint : t.mutedOnSoft,
    marginBottom: u(3),
  };
  const cell = (w: number | null, right = true): CSSProperties => ({
    width: w === null ? undefined : u(w),
    flex: w === null ? 1 : undefined,
    textAlign: right ? "right" : "left",
    paddingLeft: u(4),
  });
  const thead: CSSProperties = bold
    ? {
        background: t.main,
        color: t.onMain,
        fontWeight: 600,
        padding: `${u(6)} ${u(8)}`,
        borderRadius: u(3),
      }
    : {
        borderBottom: `${u(minimal ? 0.5 : 1)} solid ${t.line}`,
        paddingBottom: u(5),
        color: minimal ? t.faint : t.mutedOnSoft,
      };
  const header = (
    <div
      style={{
        display: "flex",
        flexDirection: minimal ? "column" : "row",
        justifyContent: "space-between",
        gap: u(minimal ? 8 : 16),
      }}
    >
      <div style={{ display: "flex", justifyContent: minimal ? "flex-end" : "flex-start" }}>
        <div style={{ textAlign: minimal ? "right" : "left" }}>
          <div
            style={{
              fontFamily: display,
              fontSize: u(bold ? 15 : minimal ? 10.5 : 13),
              fontWeight: bold || minimal ? 700 : 600,
              color: bold ? t.onMain : minimal ? t.fg : t.mainInk,
            }}
          >
            {companyName}
          </div>
          <div style={{ fontSize: u(8.5), color: bold ? t.onMainMuted : t.mutedOnSoft }}>
            RC 0000000 · TIN 00000000-0001
          </div>
        </div>
      </div>
      <div style={{ textAlign: minimal ? "left" : "right" }}>
        <div
          style={{
            fontFamily: display,
            fontSize: u(bold ? 28 : minimal ? 32 : 24),
            lineHeight: 1.15,
            fontWeight: 700,
            color: bold ? t.onMain : minimal ? t.fg : t.mainInk,
          }}
        >
          Invoice
        </div>
        <div
          style={{
            display: "flex",
            gap: u(18),
            justifyContent: minimal ? "flex-start" : "flex-end",
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontWeight: bold || minimal ? 600 : 400 }}>SAMPLE-0001 · 31 Oct 2026</span>
        </div>
        <div style={{ color: bold ? t.onMainMuted : t.mutedOnSoft }}>Due 30 Nov 2026</div>
      </div>
    </div>
  );
  return (
    <div
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ containerType: "inline-size", width: "100%" }}
    >
      <div
        style={{
          position: "relative",
          aspectRatio: "210 / 297",
          overflow: "hidden",
          background: "#FFFFFF",
          color: t.fg,
          fontSize: u(10),
          lineHeight: 1.4,
          padding: `${u(36)} ${u(40)}`,
          boxShadow: "0 1px 3px rgb(0 0 0 / 0.12)",
          borderRadius: u(4),
        }}
      >
        {minimal ? (
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              height: u(3),
              background: t.accent,
            }}
          />
        ) : null}
        {bold ? (
          <>
            <div
              style={{
                margin: `calc(-1 * ${u(36)}) calc(-1 * ${u(40)}) 0`,
                padding: `${u(24)} ${u(40)} ${u(18)}`,
                background: t.main,
                color: t.onMain,
              }}
            >
              {header}
            </div>
            <div style={{ margin: `0 calc(-1 * ${u(40)})`, height: u(4), background: t.accent }} />
          </>
        ) : (
          header
        )}

        <div
          style={{
            display: "flex",
            gap: u(24),
            marginTop: u(minimal ? 12 : 20),
            paddingTop: minimal ? u(10) : 0,
            borderTop: minimal ? `${u(0.5)} solid ${t.line}` : undefined,
          }}
        >
          {[
            ["Bill to", "Sample Client Ltd", "Sample address"],
            ["Work", "Sample contract", "1–31 Oct 2026"],
          ].map(([l, a, b]) => (
            <div
              key={l}
              style={{
                flex: 1,
                borderLeft: bold ? `${u(2)} solid ${t.main}` : undefined,
                paddingLeft: bold ? u(10) : 0,
              }}
            >
              <div style={labelStyle}>{l}</div>
              <div style={{ fontWeight: 600 }}>{a}</div>
              <div style={{ color: t.mutedOnSoft }}>{b}</div>
            </div>
          ))}
        </div>

        <div style={{ marginTop: u(20), fontSize: u(9) }}>
          <div style={{ display: "flex", fontSize: u(minimal ? 7.5 : 8.5), ...thead }}>
            <span style={cell(null, false)}>Description</span>
            <span style={cell(46)}>Qty</span>
            <span style={cell(104)}>Rate</span>
            <span style={cell(90)}>Amount</span>
          </div>
          {ROWS.map(([d, s, q, r, a], i) => (
            <div
              key={d}
              style={{
                display: "flex",
                padding: bold ? `${u(6)} ${u(8)}` : `${u(6)} 0`,
                background: bold && i % 2 === 1 ? t.soft : undefined,
                borderBottom: bold
                  ? undefined
                  : `${u(minimal ? 0.5 : 1)} solid ${minimal ? t.line : t.soft}`,
              }}
            >
              <span style={cell(null, false)}>
                {d}
                <br />
                <span style={{ fontSize: u(8), color: t.mutedOnSoft }}>{s}</span>
              </span>
              <span style={cell(46)}>{q}</span>
              <span style={cell(104)}>{r}</span>
              <span style={cell(90)}>{a}</span>
            </div>
          ))}
        </div>

        <div style={{ marginTop: u(14), marginLeft: "auto", width: u(280) }}>
          {[
            ["Subtotal", "₦597,500.00"],
            ["VAT 7.5%", "₦44,812.50"],
          ].map(([l, v]) => (
            <div
              key={l}
              style={{ display: "flex", justifyContent: "space-between", padding: `${u(3)} 0` }}
            >
              <span>{l}</span>
              <span>{v}</span>
            </div>
          ))}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              fontWeight: 700,
              marginTop: u(bold || minimal ? 6 : 3),
              ...(bold
                ? {
                    background: t.accent,
                    color: t.onAccent,
                    padding: `${u(7)} ${u(8)}`,
                    borderRadius: u(3),
                    fontSize: u(12),
                  }
                : minimal
                  ? {
                      borderTop: `${u(1.5)} solid ${t.accent}`,
                      paddingTop: u(8),
                      fontFamily: DISPLAY,
                      fontSize: u(15),
                      color: t.accent,
                    }
                  : {
                      borderTop: `${u(1)} solid ${t.line}`,
                      paddingTop: u(6),
                      fontSize: u(11),
                      color: t.mainInk,
                    }),
            }}
          >
            <span>Total due</span>
            <span>₦642,312.50</span>
          </div>
        </div>

        <div
          style={{
            marginTop: u(18),
            padding: u(14),
            borderRadius: u(bold ? 4 : minimal ? 2 : 8),
            background: t.soft,
            borderLeft: bold ? `${u(3)} solid ${t.accent}` : undefined,
            display: "flex",
            gap: u(16),
          }}
        >
          <div style={{ flex: 1 }}>
            <div style={labelStyle}>Pay by bank transfer</div>
            <div style={{ fontWeight: 600 }}>Sample Bank</div>
            <div style={{ fontSize: u(13), fontWeight: 700, letterSpacing: u(0.5) }}>
              0000 000 000
            </div>
          </div>
          <div style={{ flex: 1 }}>
            <div style={labelStyle}>Narration</div>
            <div style={{ fontWeight: 600 }}>Use SAMPLE-0001 as the transfer narration</div>
          </div>
        </div>

        <div
          style={{
            position: "absolute",
            left: u(40),
            right: u(40),
            top: `calc(100% - ${u(36)})`,
            display: "flex",
            justifyContent: "space-between",
            fontSize: u(8),
            color: t.mutedOnSoft,
          }}
        >
          <span>{companyName} · made with Metalira Ops</span>
          <span>Page 1 of 1</span>
        </div>
      </div>
    </div>
  );
}
