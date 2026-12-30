import "server-only";

import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";

import { formatDate } from "@/lib/dates";
import { maskAccount } from "@/lib/mask";
import { formatNaira, type Kobo, sumKobo } from "@/lib/money";
import {
  lessNaira,
  pensionLine,
  periodLine,
  rentLine,
  signedNaira,
  type PayslipLineView,
  type PayslipView,
} from "@/lib/payroll/payslip-view";
import { PDF_GREYS, type DocumentStyle } from "@/lib/pdf-theme";
import { registerPdfFonts } from "@/server/pdf/fonts";
import { DocFooter, DocHeader, TopStrip, resolveTheme } from "@/server/pdf/theme";

/**
 * A payslip as a PDF (slice 5.5, decision 14), made once at release with @react-pdf/renderer and
 * stored in the private `payslips` bucket. It shows the company's name and logo, the period and
 * pay date, What you earned, Taken out, Your employer also paid, This year so far, the rent line
 * and the rule set's name (WkPayslip board). Money as documents show it: ₦ with commas and two
 * decimals (DESIGN_SYSTEM "Voice"). No illustration (DESIGN_SYSTEM "Illustrations").
 *
 * Personal data (rule 9): the bank account and RSA PIN appear masked from their last 4 digits
 * only; the view never holds a full number, a NIN, a BVN or a TIN.
 *
 * Fonts: Inter, embedded so ₦ renders (src/server/pdf/fonts.ts). Next traces the files for the
 * /app/payroll routes (next.config.ts outputFileTracingIncludes).
 *
 * Slice PDF.1: drawn in the company's PDF style and colours as they stood when the run was
 * released (src/server/pdf/theme.tsx); the words, figures and their order never change.
 */

/** Geometry this document keeps in every style (the look comes from src/server/pdf/theme.tsx). */
const g = StyleSheet.create({
  rule: { borderBottomWidth: 1, borderBottomColor: PDF_GREYS.line, marginVertical: 14 },
  people: { flexDirection: "row", justifyContent: "space-between", gap: 16, marginTop: 14 },
  net: { marginTop: 14 },
  columns: { flexDirection: "row", gap: 24, marginTop: 16 },
  column: { flex: 1 },
  section: { marginTop: 14 },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 5,
    borderBottomWidth: 1,
    borderBottomColor: PDF_GREYS.line,
  },
  rowLast: { borderBottomWidth: 0, fontWeight: 600 },
  // A long line wraps beside its amount; without these it printed over the figure.
  label: { flex: 1 },
  amount: { textAlign: "right", flexShrink: 0 },
  box: { marginTop: 14, padding: 10 },
});

const money = (k: Kobo) => formatNaira(k);

function Row({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    // Never split: a two-line row at a page break would leave its amount without its words.
    <View style={last ? [g.row, g.rowLast] : g.row} wrap={false}>
      <Text style={g.label}>{label}</Text>
      <Text style={g.amount}>{value}</Text>
    </View>
  );
}

function Lines({
  lines,
  sign,
}: {
  lines: readonly PayslipLineView[];
  sign: "earning" | "less" | "plain";
}) {
  return (
    <>
      {lines.map((l, i) => (
        <Row
          key={`${l.code}-${i}`}
          label={l.label}
          value={
            sign === "less"
              ? lessNaira(l.amountKobo, money)
              : sign === "earning"
                ? signedNaira(l.amountKobo, money)
                : money(l.amountKobo)
          }
        />
      ))}
    </>
  );
}

export interface PayslipPdfOptions {
  /** The company's logo as PNG bytes (an SVG logo is left out: the name stands alone). */
  logoPng?: Uint8Array | null;
  /** When the PDF is made, for the footer. */
  madeOn: string;
  /**
   * The company's PDF style and colours in force when the run was released (slice PDF.1;
   * src/server/pdf/document-style.ts). Left out: Classic with the default colours.
   */
  documentStyle?: DocumentStyle | null;
}

export function PayslipDocument({
  view,
  options,
}: {
  view: PayslipView;
  options: PayslipPdfOptions;
}) {
  const bank = maskAccount(view.worker.bankLast4);
  const pension = pensionLine(view);
  const rent = rentLine(view, money);
  const ytd = view.yearToDate;
  const { theme, s } = resolveTheme(options.documentStyle);
  const classic = theme.style === "classic";
  return (
    <Document
      title={`Payslip ${view.month}`}
      author={view.organisation.name}
      creator="Metalira Ops"
      producer="Metalira Ops"
    >
      <Page size="A4" style={[s.page, { paddingBottom: 48 }]}>
        <TopStrip s={s} />
        <DocHeader
          s={s}
          logoPng={options.logoPng}
          name={view.organisation.name}
          details={[
            view.organisation.legalName && view.organisation.legalName !== view.organisation.name
              ? view.organisation.legalName
              : null,
            view.organisation.address,
          ]}
          title="Payslip"
          lines={[{ text: view.month }, { text: periodLine(view), tone: "small" }]}
          sizes={{
            logo: 44,
            company: { fontSize: 14, fontWeight: 700 },
            title: { fontSize: 18 },
            brand: { flexGrow: 0, maxWidth: 300 },
          }}
        />

        {classic ? <View style={g.rule} /> : null}

        <View style={classic ? [g.people, { marginTop: 0 }] : g.people}>
          <View>
            <Text style={s.label}>Employee</Text>
            <Text style={{ fontWeight: 600 }}>{view.worker.name}</Text>
            <Text style={s.muted}>
              Staff ID {view.worker.staffId}
              {view.worker.jobTitle ? ` · ${view.worker.jobTitle}` : ""}
            </Text>
            {view.taxState ? <Text style={s.muted}>Tax state {view.taxState}</Text> : null}
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={s.label}>Paid to</Text>
            <Text>
              {view.worker.bankName && bank
                ? `${view.worker.bankName} ${bank}`
                : "Bank details not on file"}
            </Text>
            <Text style={s.muted}>Pay date {formatDate(view.payDate)}</Text>
          </View>
        </View>

        <View style={[s.hero, g.net]}>
          <Text style={s.heroLabel}>YOU RECEIVED · {view.month.toUpperCase()}</Text>
          <Text style={s.heroValue}>{money(view.netKobo)}</Text>
          <Text style={s.heroNote}>
            Gross pay {money(view.grossKobo)} less {money(view.totalTakenOutKobo)} taken out
            {view.repaid.length > 0
              ? `, plus ${money(sumKobo(view.repaid.map((l) => l.amountKobo)))} of expenses repaid`
              : ""}
          </Text>
        </View>

        <View style={g.columns}>
          <View style={g.column}>
            <Text style={s.sectionLabel}>What you earned</Text>
            <Lines lines={view.earned} sign="earning" />
            <Row label="Gross pay" value={money(view.grossKobo)} last />
          </View>
          <View style={g.column}>
            <Text style={s.sectionLabel}>Taken out</Text>
            <Lines lines={view.takenOut} sign="less" />
            <Row label="Total taken out" value={lessNaira(view.totalTakenOutKobo, money)} last />
          </View>
        </View>

        {view.repaid.length > 0 ? (
          <View style={{ marginTop: 8 }}>
            <Text style={s.sectionLabel}>Expenses repaid</Text>
            <Lines lines={view.repaid} sign="earning" />
            <Text style={s.small}>Not part of gross pay.</Text>
          </View>
        ) : null}

        {view.carriedForwardKobo > 0n ? (
          <Text style={[s.small, { marginTop: 8 }]}>
            {money(view.carriedForwardKobo)} of deductions didn&apos;t fit this month and is still
            owed. HR takes it from a later pay.
          </Text>
        ) : null}

        <View style={g.columns}>
          <View style={g.column}>
            {/* As the screen: the box only when the employer paid something. */}
            {view.employer.length > 0 ? (
              <View style={[s.panel, g.box]}>
                <Text style={s.label}>Your employer also paid</Text>
                <Lines lines={view.employer} sign="plain" />
                {pension ? <Text style={[s.small, { marginTop: 6 }]}>{pension}</Text> : null}
              </View>
            ) : null}
          </View>
          <View style={g.column}>
            <View style={g.section}>
              <Text style={s.sectionLabel}>This year so far ({ytd.year})</Text>
              <Row label="Gross pay" value={money(ytd.grossKobo)} />
              <Row label="Income tax" value={money(ytd.payeKobo)} />
              <Row label="Your pension" value={money(ytd.pensionEmployeeKobo)} />
              {ytd.nhfKobo > 0n ? (
                <Row label="Housing fund (NHF)" value={money(ytd.nhfKobo)} />
              ) : null}
              <Row label="Net pay" value={money(ytd.netKobo)} last />
            </View>
          </View>
        </View>

        {rent ? <Text style={[s.muted, { marginTop: 14 }]}>{rent}</Text> : null}
        {view.ruleSetName ? (
          <Text style={[s.small, { marginTop: 6 }]}>
            Worked out with the payroll rules {view.ruleSetName}.
          </Text>
        ) : null}

        <DocFooter
          s={s}
          left={`${view.organisation.name} · made with Metalira Ops on ${formatDate(options.madeOn)}`}
          right={<Text>Keep this payslip. Questions go to HR.</Text>}
        />
      </Page>
    </Document>
  );
}

/** Renders one payslip's PDF. The bytes are never logged. */
export async function renderPayslipPdf(
  view: PayslipView,
  options: PayslipPdfOptions,
): Promise<Uint8Array> {
  registerPdfFonts();
  const buffer = await renderToBuffer(<PayslipDocument view={view} options={options} />);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
