import "server-only";

import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";

import { formatDate } from "@/lib/dates";
import type { ReportTable, ServiceReportView } from "@/lib/reports/service-report";
import type { DocumentStyle } from "@/lib/pdf-theme";
import { registerPdfFonts } from "@/server/pdf/fonts";
import {
  DocFooter,
  DocHeader,
  TopStrip,
  resolveTheme,
  rowStyle,
  type PdfStyles,
} from "@/server/pdf/theme";

/**
 * The client service report as a PDF (slice L2.12, decision 31), drawn from the words in
 * src/lib/reports/service-report.ts, with the invoice PDF's look (Inter, the company's PNG logo,
 * the same greys and table rules). Built on request and streamed: never stored, never emailed
 * (Lira emails nothing; the person sends it on). It holds no bank details and no personal
 * numbers; staff are named in full (owner's answer 6).
 *
 * Slice PDF.1: drawn in the company's PDF style and colours (src/server/pdf/theme.tsx); the report
 * is made on request, so it takes the style in force when it is made.
 */

/** Geometry this document keeps in every style (the look comes from src/server/pdf/theme.tsx). */
const g = StyleSheet.create({
  client: { marginTop: 18, padding: 12 },
  section: { marginTop: 20 },
  intro: { fontSize: 9, marginTop: 2, marginBottom: 6 },
  total: { flexDirection: "row", paddingVertical: 5, fontWeight: 700 },
  first: { flex: 1, paddingRight: 8 },
  cell: { width: 78, textAlign: "right", paddingLeft: 4 },
  textCell: { width: 110, paddingLeft: 4 },
  empty: { fontSize: 9 },
  staffSite: { marginTop: 6, fontWeight: 600 },
  person: { fontSize: 9.5 },
  note: { fontSize: 9, marginTop: 3 },
});

function cellStyle(table: ReportTable, i: number) {
  if (i === 0) return g.first;
  return table.numeric[i] ? g.cell : g.textCell;
}

function Table({ table, s }: { table: ReportTable; s: PdfStyles }) {
  return (
    <View style={g.section}>
      <View wrap={false}>
        <Text style={s.heading}>{table.heading}</Text>
        <Text style={[g.intro, s.muted]}>{table.intro}</Text>
        {table.rows.length > 0 ? (
          <View style={s.thead}>
            {table.columns.map((c, i) => (
              <Text key={c} style={cellStyle(table, i)}>
                {c}
              </Text>
            ))}
          </View>
        ) : (
          <Text style={[g.empty, s.muted]}>{table.empty}</Text>
        )}
      </View>
      {table.rows.map((row, r) => (
        <View key={r} style={[...rowStyle(s, r), { paddingVertical: 5 }]} wrap={false}>
          {row.map((value, i) => (
            <Text key={i} style={cellStyle(table, i)}>
              {value}
            </Text>
          ))}
        </View>
      ))}
      {table.total && table.rows.length > 0 ? (
        <View style={g.total} wrap={false}>
          {table.total.map((value, i) => (
            <Text key={i} style={cellStyle(table, i)}>
              {value}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function ServiceReportDocument({
  view,
  logoPng,
  madeOn,
  documentStyle,
}: {
  view: ServiceReportView;
  logoPng: Uint8Array | null;
  madeOn: string;
  documentStyle?: DocumentStyle | null;
}) {
  const { s } = resolveTheme(documentStyle);
  return (
    <Document
      title={`${view.title}: ${view.clientName}, ${view.monthLabel}`}
      author={view.companyName}
      creator="Metalira Ops"
      producer="Metalira Ops"
    >
      <Page size="A4" style={s.page}>
        <TopStrip s={s} />
        <DocHeader
          s={s}
          logoPng={logoPng}
          name={view.companyName}
          details={[]}
          title={view.title}
          lines={[{ text: view.monthLabel }, { text: view.periodLine, tone: "muted" }]}
          titleWidth={200}
          sizes={{ title: { fontSize: 22 } }}
        />

        <View style={[s.panel, g.client]}>
          <Text style={s.label}>Prepared for</Text>
          <Text style={s.strong}>{view.clientName}</Text>
        </View>

        {view.tables.map((t) => (
          <Table key={t.heading} table={t} s={s} />
        ))}

        {view.staff ? (
          <View style={g.section}>
            <View wrap={false}>
              <Text style={s.heading}>{view.staff.heading}</Text>
              <Text style={[g.intro, s.muted]}>{view.staff.intro}</Text>
              {view.staff.sites.length === 0 ? (
                <Text style={[g.empty, s.muted]}>{view.staff.empty}</Text>
              ) : null}
            </View>
            {view.staff.sites.map((site) => (
              <View key={site.site}>
                <Text style={g.staffSite}>{site.site}</Text>
                {site.people.map((p, i) => (
                  <Text key={i} style={g.person}>
                    {p}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        ) : null}

        {view.notes.length > 0 ? (
          <View style={g.section} wrap={false}>
            <Text style={s.label}>Notes</Text>
            {view.notes.map((n) => (
              <Text key={n} style={[g.note, s.muted]}>
                {n}
              </Text>
            ))}
          </View>
        ) : null}

        <DocFooter
          s={s}
          left={`${view.companyName} · made with Metalira Ops on ${formatDate(madeOn)}`}
        />
      </Page>
    </Document>
  );
}

export async function renderServiceReportPdf(
  view: ServiceReportView,
  options: {
    logoPng: Uint8Array | null;
    madeOn: string;
    /** Slice PDF.1: the company's PDF style now (the report is made on request, never stored). */
    documentStyle?: DocumentStyle | null;
  },
): Promise<Uint8Array> {
  registerPdfFonts();
  const buffer = await renderToBuffer(
    <ServiceReportDocument
      view={view}
      logoPng={options.logoPng}
      madeOn={options.madeOn}
      documentStyle={options.documentStyle}
    />,
  );
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
