import "server-only";

import { Document, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";

import { formatDateTime } from "@/lib/dates";
import { checkedWithWords, PDF_FINGERPRINT, SENDER_SENT_INVITE, letterBlocks } from "@/lib/letters";
import type { DocumentStyle } from "@/lib/pdf-theme";
import { registerPdfFonts } from "@/server/pdf/fonts";
import { DocFooter, DocHeader, TopStrip, resolveTheme } from "@/server/pdf/theme";

/**
 * A letter as a PDF (slice 2.2a), drawn from the text fixed when it was sent, in the company's style of
 * that day (PDF.1). Made once and stored: the first is what the person reads; the second, made after they
 * sign, has the same pages and one more that says who signed, when and how, and names the first one's
 * fingerprint. Neither is ever made again.
 */
const g = StyleSheet.create({
  text: { marginTop: 10, fontSize: 11, lineHeight: 1.5 },
  heading: { marginTop: 18 },
  bullet: { flexDirection: "row", gap: 8, marginTop: 5, fontSize: 11, lineHeight: 1.5 },
  bulletText: { flex: 1 },
  signer: { marginTop: 28 },
  fact: { marginTop: 14 },
  mono: { fontSize: 8.5 },
});

export interface LetterForPdf {
  name: string;
  kind: "sign" | "confirm";
  body: string;
  companyName: string;
  companyAddress: string | null;
  personName: string;
  staffId: string;
  signerName: string;
  signerRole: string;
  /** The login behind the name. On the page of facts only. */
  /** Only a letter to sign keeps it. */
  signerEmail: string | null;
  sentAt: string;
  logoPng: Uint8Array | null;
  documentStyle: DocumentStyle | null;
}

export interface SignatureForPdf {
  typedName: string;
  statement: string;
  at: string;
  checkedWith: "pin" | "password" | null;
  pdfSha256: string;
  bodySha256: string;
  /** For a PIN: when it was last set, and the last sign-in invite, so anyone can see who could have set it. */
  pinSetAt: string | null;
  inviteSentAt: string | null;
  inviteSentBy: string | null;
  inviteBySender: boolean;
}

/** 64 characters in groups of 8, so it can be compared by eye. */
export const fingerprintGroups = (sha: string) => sha.match(/.{1,8}/g)!.join(" ");

export function LetterDocument({
  letter,
  signature,
}: {
  letter: LetterForPdf;
  signature: SignatureForPdf | null;
}) {
  const { s } = resolveTheme(letter.documentStyle);
  const left = `${letter.companyName} · ${letter.name} · ${letter.personName}, ${letter.staffId}`;
  const facts: [string, string, boolean?][] = signature
    ? [
        ["Signed by", `${signature.typedName}`],
        ["On the company's record as", `${letter.personName}, staff ID ${letter.staffId}`],
        ["They ticked", `"${signature.statement}"`],
        ["When", `${formatDateTime(signature.at)}, Lagos time`],
        ["How", `They were ${checkedWithWords(signature.checkedWith)}.`],
        ...(signature.pinSetAt
          ? ([["Their PIN was last set", `${formatDateTime(signature.pinSetAt)}, Lagos time`]] as [
              string,
              string,
            ][])
          : []),
        ...(signature.inviteSentAt
          ? ([
              [
                "The invite that PIN was set from",
                `Sent by ${signature.inviteSentBy ?? "somebody no longer named"}, ${formatDateTime(signature.inviteSentAt)}, Lagos time.${signature.inviteBySender ? ` ${SENDER_SENT_INVITE}` : ""}`,
              ],
            ] as [string, string][])
          : []),
        [
          "Signed for the company by",
          `${letter.signerName}, ${letter.signerRole}${letter.signerEmail ? `, signed in as ${letter.signerEmail}` : ""}`,
        ],
        ["Sent", `${formatDateTime(letter.sentAt)}, Lagos time`],
        [`${PDF_FINGERPRINT} (SHA-256)`, fingerprintGroups(signature.pdfSha256), true],
        ["Fingerprint of its text (SHA-256)", fingerprintGroups(signature.bodySha256), true],
      ]
    : [];
  return (
    <Document
      title={letter.name}
      author={letter.companyName}
      creator="Metalira Ops"
      producer="Metalira Ops"
    >
      <Page size="A4" style={s.page}>
        <TopStrip s={s} />
        <DocHeader
          s={s}
          logoPng={letter.logoPng}
          name={letter.companyName}
          details={[letter.companyAddress]}
          title=""
          lines={[]}
          sizes={{ logo: 44 }}
        />
        <Text style={[s.heading, g.heading]}>{letter.name}</Text>
        {letterBlocks(letter.body).map((b, i) =>
          b.type === "heading" ? (
            <Text key={i} style={[s.heading, g.heading]} minPresenceAhead={40}>
              {b.text}
            </Text>
          ) : b.type === "paragraph" ? (
            <Text key={i} style={g.text}>
              {b.text}
            </Text>
          ) : (
            <View key={i} style={{ marginTop: 5 }}>
              {b.items.map((item, j) => (
                <View key={j} style={g.bullet}>
                  <Text>•</Text>
                  <Text style={g.bulletText}>{item}</Text>
                </View>
              ))}
            </View>
          ),
        )}
        <View style={g.signer} wrap={false}>
          <Text style={s.small}>
            {letter.kind === "sign" ? "Signed for the company by" : "Sent for the company by"}
          </Text>
          <Text style={s.strong}>
            {letter.signerName}, {letter.signerRole}
          </Text>
          <Text style={s.small}>{formatDateTime(letter.sentAt)}, Lagos time</Text>
        </View>
        <DocFooter s={s} left={left} />
      </Page>
      {signature ? (
        <Page size="A4" style={s.page}>
          <TopStrip s={s} />
          <Text style={s.heading}>Signed electronically</Text>
          <Text style={g.text}>
            {letter.personName} signed &quot;{letter.name}&quot; in Metalira Ops. The pages before
            this one have the text they read on screen.
          </Text>
          {facts.map(([label, value, mono]) => (
            <View key={label} style={g.fact} wrap={false}>
              <Text style={s.small}>{label}</Text>
              <Text style={mono ? g.mono : s.strong}>{value}</Text>
            </View>
          ))}
          <Text style={s.note}>
            The company keeps the PDF as sent as its own file: the same text, stored before they
            signed. They could open it, and didn&apos;t have to. Its fingerprint, worked out again,
            is the one above while not one character of that file has changed.
          </Text>
          <DocFooter s={s} left={left} />
        </Page>
      ) : null}
    </Document>
  );
}

export async function renderLetterPdf(
  letter: LetterForPdf,
  signature: SignatureForPdf | null = null,
): Promise<Uint8Array> {
  registerPdfFonts();
  return new Uint8Array(
    await renderToBuffer(<LetterDocument letter={letter} signature={signature} />),
  );
}
