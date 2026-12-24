import { APP_NAME } from "@/lib/app";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "../layout";

export type ShiftSwapEmailProps = {
  organisationName: string | null;
  workerName: string;
  /** "Fri 8 Jan, 18:00 to 06:00". */
  shiftLine: string;
  /** Absolute URL of /app/roster/swaps. */
  openUrl: string;
  appUrl: string;
};

export const shiftSwapSubject = (organisationName: string | null) =>
  `A shift request to decide${organisationName ? ` at ${organisationName}` : ""}`;

/** Tells a manager that a worker's swap or open-shift request is waiting (slice 3.1). */
export function ShiftSwapEmail({
  organisationName,
  workerName,
  shiftLine,
  openUrl,
  appUrl,
}: ShiftSwapEmailProps) {
  const company = organisationName ?? "your company";
  return (
    <EmailLayout
      appUrl={appUrl}
      preview={`${workerName} asked for the shift on ${shiftLine}.`}
      reason={`You received this email because you can change the rota at ${company} in ${APP_NAME}.`}
    >
      <EmailHeading>A shift request needs your decision</EmailHeading>
      <EmailText>
        {workerName} asked for the shift on {shiftLine}.
      </EmailText>
      <EmailText>
        Nothing changes until you approve it, and it must be before the shift starts.
      </EmailText>
      <EmailButton href={openUrl}>Open the request</EmailButton>
    </EmailLayout>
  );
}

export default ShiftSwapEmail;
