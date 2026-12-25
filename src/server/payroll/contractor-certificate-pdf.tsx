import "server-only";

import { Document, Page, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { SupabaseClient } from "@supabase/supabase-js";

import { rateText } from "@/lib/contractors";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, toKobo } from "@/lib/money";
import { documentMoment, loadDocumentStyle, styleOnly } from "@/server/pdf/document-style";
import { registerPdfFonts } from "@/server/pdf/fonts";
import { DocFooter, DocHeader, TopStrip, resolveTheme } from "@/server/pdf/theme";
import type { Database } from "@/types/db";

/**
 * The withholding tax credit certificate for one paid contractor payment (slice 3.10). Made on
 * each download from the payment's own figures (which never change); nothing is stored. Its form
 * is not one any authority has published: confirm with an adviser.
 */
export async function renderWhtCertificate(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  payment: {
    id: string;
    description: string;
    payee_name: string;
    payee_tin: string | null;
    authority: string;
    paid_on: string | null;
    gross_kobo: number;
    wht_rate_bps: number;
    wht_kobo: number;
  },
): Promise<Uint8Array> {
  const { data: org, error } = await supabase
    .from("organisations")
    .select("name, legal_name, rc_number, tin, address")
    .eq("id", organisationId)
    .single();
  if (error) throw new Error(`Could not read the company (${error.code})`);
  const style = await loadDocumentStyle(supabase, organisationId, documentMoment(payment.paid_on));
  registerPdfFonts();
  const { s } = resolveTheme(styleOnly(style));
  const name = org.legal_name ?? org.name;
  const number = `WHT-${payment.id.slice(0, 8).toUpperCase()}`;
  const rows: [string, string][] = [
    ["Paid to", payment.payee_name],
    ["Their TIN", payment.payee_tin ?? "Not given"],
    ["For", payment.description],
    ["Date paid", formatDate(payment.paid_on!)],
    ["Amount before VAT", formatNaira(toKobo(payment.gross_kobo))],
    ["Rate", rateText(payment.wht_rate_bps)],
    ["Tax withheld", formatNaira(toKobo(payment.wht_kobo))],
    ["Tax authority", payment.authority],
  ];
  const buffer = await renderToBuffer(
    <Document title={number} author={name} creator="Metalira Ops" producer="Metalira Ops">
      <Page size="A4" style={s.page}>
        <TopStrip s={s} />
        <DocHeader
          s={s}
          logoPng={null}
          name={name}
          details={[
            [org.rc_number ? `RC ${org.rc_number}` : null, org.tin ? `TIN ${org.tin}` : null]
              .filter(Boolean)
              .join(" · ") || null,
            org.address,
          ]}
          title="Withholding tax certificate"
          lines={[{ text: number }]}
          titleWidth={220}
        />
        <View style={{ marginTop: 18, gap: 10 }}>
          {rows.map(([label, value]) => (
            <View key={label}>
              <Text style={s.label}>{label}</Text>
              <Text style={s.strong}>{value}</Text>
            </View>
          ))}
        </View>
        <Text style={[s.note, { marginTop: 18 }]}>
          {name} withheld this tax from the payment above, to pay to the {payment.authority}. This
          certificate is not the authority&apos;s receipt.
        </Text>
        <DocFooter s={s} left={`${name} · made with Metalira Ops on ${formatDate(lagosToday())}`} />
      </Page>
    </Document>,
  );
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
