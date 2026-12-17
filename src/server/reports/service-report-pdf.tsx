import "server-only";

import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";

import { formatDate } from "@/lib/dates";
import type { ReportTable, ServiceReportView } from "@/lib/reports/service-report";
import { registerPdfFonts } from "@/server/pdf/fonts";

/**
 * The client service report as a PDF (slice L2.12, decision 31), drawn from the words in
 * src/lib/reports/service-report.ts, with the invoice PDF's look (Inter, the company's PNG logo,
 * the same greys and table rules). Built on request and streamed: never stored, never emailed
 * (Lira emails nothing; the person sends it on). It holds no bank details and no personal
 * numbers; staff are named in full (owner's answer 6).
 */

const FG = "#0A0A0A";
const MUTED = "#52525B";
const LINE = "#E4E4E7";
const SURFACE = "#F4F4F5";

const s = StyleSheet.create({
  page: {
    fontFamily: "Inter",
    fontSize: 10,
    color: FG,
    paddingTop: 36,
    paddingBottom: 56,
    paddingHorizontal: 40,
    lineHeight: 1.4,
  },
  header: { flexDirection: "row", justifyContent: "space-between", gap: 16 },
  brand: { flexDirection: "row", gap: 10, alignItems: "center", flexShrink: 1, flexGrow: 1 },
  brandText: { flexShrink: 1 },
  logo: { width: 52, height: 52, objectFit: "contain" },
  company: { fontSize: 13, lineHeight: 1.3, fontWeight: 600 },
  muted: { color: MUTED },
  titleBlock: { alignItems: "flex-end", width: 200, flexShrink: 0 },
  title: { fontSize: 22, lineHeight: 1.2, fontWeight: 700 },
  client: { marginTop: 18, padding: 12, borderRadius: 8, backgroundColor: SURFACE },
  label: {
    fontSize: 8,
    fontWeight: 600,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: MUTED,
    marginBottom: 3,
  },
  strong: { fontWeight: 600 },
  section: { marginTop: 20 },
  heading: { fontSize: 12, lineHeight: 1.3, fontWeight: 600 },
  intro: { fontSize: 9, color: MUTED, marginTop: 2, marginBottom: 6 },
  thead: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    paddingBottom: 4,
    color: MUTED,
    fontSize: 8.5,
  },
  tr: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: SURFACE,
    paddingVertical: 5,
  },
  total: { flexDirection: "row", paddingVertical: 5, fontWeight: 700 },
  first: { flex: 1, paddingRight: 8 },
  cell: { width: 78, textAlign: "right", paddingLeft: 4 },
  textCell: { width: 110, paddingLeft: 4 },
  empty: { fontSize: 9, color: MUTED },
  staffSite: { marginTop: 6, fontWeight: 600 },
  person: { fontSize: 9.5 },
  note: { fontSize: 9, color: MUTED, marginTop: 3 },
  footer: {
    position: "absolute",
    bottom: 24,
    left: 40,
    right: 40,
    fontSize: 8,
    color: MUTED,
    flexDirection: "row",
    justifyContent: "space-between",
  },
});

function cellStyle(table: ReportTable, i: number) {
  if (i === 0) return s.first;
  return table.numeric[i] ? s.cell : s.textCell;
}

function Table({ table }: { table: ReportTable }) {
  return (
    <View style={s.section}>
      <View wrap={false}>
        <Text style={s.heading}>{table.heading}</Text>
        <Text style={s.intro}>{table.intro}</Text>
        {table.rows.length > 0 ? (
          <View style={s.thead}>
            {table.columns.map((c, i) => (
              <Text key={c} style={cellStyle(table, i)}>
                {c}
              </Text>
            ))}
          </View>
        ) : (
          <Text style={s.empty}>{table.empty}</Text>
        )}
      </View>
      {table.rows.map((row, r) => (
        <View key={r} style={s.tr} wrap={false}>
          {row.map((value, i) => (
            <Text key={i} style={cellStyle(table, i)}>
              {value}
            </Text>
          ))}
        </View>
      ))}
      {table.total && table.rows.length > 0 ? (
        <View style={s.total} wrap={false}>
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
}: {
  view: ServiceReportView;
  logoPng: Uint8Array | null;
  madeOn: string;
}) {
  return (
    <Document
      title={`${view.title}: ${view.clientName}, ${view.monthLabel}`}
      author={view.companyName}
      creator="Metalira Ops"
      producer="Metalira Ops"
    >
      <Page size="A4" style={s.page}>
        <View style={s.header}>
          <View style={s.brand}>
            {logoPng ? (
              // eslint-disable-next-line jsx-a11y/alt-text -- a PDF image, not an <img>
              <Image style={s.logo} src={{ data: Buffer.from(logoPng), format: "png" }} />
            ) : null}
            <View style={s.brandText}>
              <Text style={s.company}>{view.companyName}</Text>
            </View>
          </View>
          <View style={s.titleBlock}>
            <Text style={s.title}>{view.title}</Text>
            <Text>{view.monthLabel}</Text>
            <Text style={s.muted}>{view.periodLine}</Text>
          </View>
        </View>

        <View style={s.client}>
          <Text style={s.label}>Prepared for</Text>
          <Text style={s.strong}>{view.clientName}</Text>
        </View>

        {view.tables.map((t) => (
          <Table key={t.heading} table={t} />
        ))}

        {view.staff ? (
          <View style={s.section}>
            <View wrap={false}>
              <Text style={s.heading}>{view.staff.heading}</Text>
              <Text style={s.intro}>{view.staff.intro}</Text>
              {view.staff.sites.length === 0 ? (
                <Text style={s.empty}>{view.staff.empty}</Text>
              ) : null}
            </View>
            {view.staff.sites.map((site) => (
              <View key={site.site}>
                <Text style={s.staffSite}>{site.site}</Text>
                {site.people.map((p, i) => (
                  <Text key={i} style={s.person}>
                    {p}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        ) : null}

        {view.notes.length > 0 ? (
          <View style={s.section} wrap={false}>
            <Text style={s.label}>Notes</Text>
            {view.notes.map((n) => (
              <Text key={n} style={s.note}>
                {n}
              </Text>
            ))}
          </View>
        ) : null}

        <View style={s.footer} fixed>
          <Text>
            {view.companyName} · made with Metalira Ops on {formatDate(madeOn)}
          </Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  );
}

export async function renderServiceReportPdf(
  view: ServiceReportView,
  options: { logoPng: Uint8Array | null; madeOn: string },
): Promise<Uint8Array> {
  registerPdfFonts();
  const buffer = await renderToBuffer(
    <ServiceReportDocument view={view} logoPng={options.logoPng} madeOn={options.madeOn} />,
  );
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
