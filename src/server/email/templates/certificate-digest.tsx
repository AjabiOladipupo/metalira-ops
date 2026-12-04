import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type CertificateDigestEmailProps = {
  organisationName: string | null;
  /** Certificates that entered their warning window today. */
  entering: number;
  /** Certificates that expired today. */
  expiredToday: number;
  /** All expiring (inside their warning window, not yet expired). */
  expiring: number;
  /** All expired and not yet replaced. */
  expired: number;
  /** Workers' own uploads waiting for a check (owner, 4 Dec 2026). */
  waiting?: number;
  /** Of those, uploaded in the last 24 hours. */
  waitingNew?: number;
  /** Absolute URL of People > Certificates. */
  listUrl: string;
  appUrl: string;
};

const certs = (n: number) => `${n} ${n === 1 ? "certificate" : "certificates"}`;

export function certificateDigestSubject(
  entering: number,
  expiredToday: number,
  waitingNew = 0,
): string {
  if (expiredToday > 0 && entering > 0) {
    return `${certs(expiredToday)} expired today, ${entering} more expiring soon`;
  }
  if (expiredToday > 0) return `${certs(expiredToday)} expired today`;
  if (entering > 0) return `${certs(entering)} expiring soon`;
  return `${waitingNew} new ${waitingNew === 1 ? "certificate" : "certificates"} to check`;
}

/**
 * The managers' daily certificate digest (slice L2.16): counts only, sent only on a day when a
 * certificate entered its warning window or expired, or a worker uploaded one to check. No names,
 * no numbers, no files: the list is in the app.
 */
export function CertificateDigestEmail({
  organisationName,
  entering,
  expiredToday,
  expiring,
  expired,
  waiting = 0,
  waitingNew = 0,
  listUrl,
  appUrl,
}: CertificateDigestEmailProps) {
  const company = organisationName ?? "your company";
  const lines = [
    expiredToday > 0 ? `${certs(expiredToday)} expired today.` : null,
    entering > 0 ? `${certs(entering)} started their renewal warning today.` : null,
    waiting > 0
      ? `${certs(waiting)} uploaded by workers ${waiting === 1 ? "is" : "are"} waiting for a check${waitingNew > 0 ? ` (${waitingNew} new)` : ""}. Until one is confirmed, the certificate before stays in use.`
      : null,
  ].filter((l): l is string => l !== null);
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={lines.join(" ")}
      reason={`You received this email because you manage people's certificates at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>Certificates to renew</EmailHeading>
      {lines.map((line) => (
        <EmailText key={line}>{line}</EmailText>
      ))}
      <EmailText>
        In all: {expiring} expiring soon and {expired} expired. A missing or expired certificate
        shows on the roster as a warning; it never blocks a shift.
      </EmailText>
      <EmailButton href={listUrl}>
        {entering + expiredToday > 0 ? "See who and remind them" : "See who and check them"}
      </EmailButton>
    </EmailLayout>
  );
}

export default CertificateDigestEmail;
