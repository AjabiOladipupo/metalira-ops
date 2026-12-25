/**
 * The README.txt at the end of each data export (slice 9.2). Pure, so tests/unit/data-export
 * checks it. It says what the ZIP holds, the date range, each file with its rows (or why it is
 * missing), and how values are written. It never holds a personal number, an address or a
 * phone number: names, staff IDs and dates only.
 */

export interface ReadmeFile {
  path: string;
  /** What the file is, in a few words. */
  about: string;
  rows: number | null;
  first: string | null;
  last: string | null;
  /** Why the file is missing or short ("couldn't be read (42501)"). */
  note?: string;
}

export interface ReadmeBase {
  companyName: string;
  /** ISO moment the export was made. */
  madeAt: string;
  /** Who made it: a name, never an email. */
  madeBy: string;
  files: readonly ReadmeFile[];
  /** Storage files carried, and their total size text ("1.2 GB"). */
  attachments: { count: number; size: string } | null;
  /** Set when the time or size limit cut the export short. */
  incomplete: string | null;
  /** What the builder's role left out, and why (review fix M1): one line each. */
  leftOut?: readonly string[];
  /** Parts of the app switched off for the company, whose records are here all the same (12.0). */
  switchedOff?: readonly string[];
}

export interface CompanyReadme extends ReadmeBase {
  kind: "company";
  /** The company's first record (its creation) as an ISO date. */
  since: string;
  withFiles: boolean;
  skippedBuckets: readonly string[];
}

export interface WorkerReadme extends ReadmeBase {
  kind: "worker";
  /** "Bisi Ade (EMP-7)". */
  person: string;
  /** Reports that name them and are left out (FU.1). */
  withheldIncidents: number;
  /** Slice 14.5: whether they had phone alerts on, in words. Null when it couldn't be read. */
  phoneAlerts?: string | null;
  /** Slice 2.2a: letters taken back as sent to the wrong person. */
  lettersBack?: number;
  /** Slice 2.2b: job offers to the address on their record that aren't in the copy. */
  offersElsewhere?: number;
  /** True when this export answers the person's own request from the worker app. */
  answersRequest: boolean;
}

const LINE = "=".repeat(72);

function dateOf(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "";
}

function fileLines(files: readonly ReadmeFile[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    const rows = f.rows === null ? "" : ` (${f.rows} ${f.rows === 1 ? "row" : "rows"}`;
    const range =
      f.rows && f.first ? `, ${dateOf(f.first)} to ${dateOf(f.last)})` : f.rows === null ? "" : ")";
    out.push(`- ${f.path}${rows}${range}: ${f.about}${f.note ? `. ${f.note}` : ""}`);
  }
  return out;
}

const HOW_VALUES = [
  "How values are written",
  "- CSV files are UTF-8 with a byte order mark, comma separated, CRLF line ends.",
  "- One file per table; the first line names the columns as the database does.",
  "- Money is in kobo (whole numbers, 100 kobo = 1 naira) with the row's currency, exactly as",
  "  stored. Divide by 100 for naira. Nothing is rounded.",
  "- Dates are YYYY-MM-DD; times are ISO 8601 in UTC (the +00:00 at the end).",
  "- Lists and structured values are JSON. Empty means no value.",
  "- A cell that starts with = + - or @ has a ' in front, so a spreadsheet shows it as text.",
];

export function buildReadme(info: CompanyReadme | WorkerReadme): string {
  const lines: string[] = [];
  if (info.kind === "company") {
    lines.push(
      `${info.companyName}: full data export`,
      LINE,
      `Made ${info.madeAt} by ${info.madeBy} in Metalira.`,
      `Covers everything from ${dateOf(info.since)} (when the company's account was opened) to the moment above.`,
      "",
      "What is in it",
      "- data/<area>/<table>.csv: every table that holds the company's records, as your role reads",
      "  them, grouped by the part of the app it belongs to, switched on or off.",
      "- data/company/team-members.csv: the people with a manager login, by name.",
      info.withFiles
        ? "- files/<store>/...: documents and photos kept for the company, in the same folders."
        : "- No files: this export was made without documents and photos.",
      "",
      "Personal numbers",
      "- NIN, bank account numbers, RSA PINs, NHF, certificate and health plan numbers stay encrypted:",
      '  their columns say "Encrypted" where a value is held. Show them in full on screen, or',
      "  answer a person's data request from their page, which gives them their own in full.",
    );
    lines.push(
      "",
      "Team chat",
      "- Chats, and the photos, files and voice notes in them, aren't in this export: they are private",
      "  to the people in them. Nor are chat reports, blocks and who read the chat notice.",
      "",
      "Morning brief",
      "- Whether someone reads theirs isn't in this export. Stopping or starting one is in the",
      "  activity log.",
    );
    if (info.withFiles && info.skippedBuckets.length > 0) {
      lines.push("", "Files left out", ...info.skippedBuckets.map((b) => `- ${b}`));
    }
  } else {
    lines.push(
      `${info.person}: copy of personal data held by ${info.companyName}`,
      LINE,
      `Made ${info.madeAt} by ${info.madeBy} in Metalira${info.answersRequest ? ", answering their request from the worker app" : ""}.`,
      "Covers every record about them, from their first record to the moment above.",
      "",
      "What is in it",
      "- data/<table>.csv: each table's rows about them, including their own personal numbers in",
      "  full (NIN, bank account, RSA PIN, NHF number, certificate and health plan numbers). Keep this file safe",
      "  and hand it only to them.",
      "- data/person_field_values.csv, if the company has fields of its own: every answer ever",
      "  written about them, with the field's name. Those kept as HR only are in it too.",
      "- data/punch-locations.csv: where each clock-in and clock-out was made.",
      "- data/audit-log.csv: the history of changes to their records (who and when).",
      "  Some lines, such as a file opened or employment ended, are written by the app for the manager",
      "  and not by the database itself. They say who, when and what, and leave out the reason and",
      "  details typed with them. The changed records tell those. Lines the app doesn't know, and",
      "  lines about a document taken off their record as a mistake, are left out.",
      "- files/...: their payslips, documents, certificates, agreements, relief proofs, clock-in",
      "  selfies, profile picture and photos they added to their own incident reports.",
      "- Documents marked HR only in the app are here too. A file put on this person's record by",
      "  mistake and taken off again isn't: it is somebody else's.",
      "- Letters sent to them are here with what each says, those taken back too.",
      ...(info.lettersBack
        ? [
            `- ${info.lettersBack} ${info.lettersBack === 1 ? "letter was" : "letters were"} taken back as sent to the wrong person. What ${info.lettersBack === 1 ? "it says is" : "they say is"} somebody`,
            "  else's, so data/letters-taken-back.csv says only when each was sent and taken back, and by whom.",
          ]
        : []),
      ...(info.offersElsewhere
        ? [
            `- For HR: ${info.offersElsewhere} ${info.offersElsewhere === 1 ? "job offer" : "job offers"} to the email address on this record ${info.offersElsewhere === 1 ? "isn't" : "aren't"} in this copy, because the app`,
            "  hasn't been shown that the address is this person's. An owner, a super admin or HR can make a copy of",
            "  those from the offer's page, after checking who is asking.",
          ]
        : []),
      "- Not here: whether they stopped their morning brief, and the last day they opened one. The",
      "  app keeps both for them alone.",
    );
    lines.push(
      "",
      "Team chat",
      "- The messages they wrote aren't here. Whoever makes this copy must never read them. They",
      "  download their own: open Chat, then Download the messages you wrote. Someone who can no",
      "  longer sign in: ask an adviser how to give them theirs (confirm with an adviser).",
      "- The app also knows, for a day, when they last had chat open. Nobody is shown that.",
      "- Also not here, whether or not there are any: reports they made or that are about them, whom",
      "  they blocked or who blocked them, and when they read the chat notice. If they ask for those,",
      "  ask an adviser first (confirm with an adviser).",
    );
    if (info.phoneAlerts) lines.push("", "Phone alerts", `- ${info.phoneAlerts}`);
    if (info.withheldIncidents > 0) {
      lines.push(
        "",
        "Left out",
        `- ${info.withheldIncidents} incident ${info.withheldIncidents === 1 ? "report names" : "reports name"} this person. The app never shows a report to the person it`,
        "  names, so they are not in this copy. Decide with an adviser whether to give them, and in",
        "  what form (confirm with an adviser).",
      );
    }
  }
  if (info.kind === "company" && info.switchedOff && info.switchedOff.length > 0) {
    lines.push(
      "",
      "Switched off in the app, and still in this export",
      `- ${info.switchedOff.join(", ")}. Switching a part off hides it on screen and deletes nothing:`,
      `  its records${info.withFiles ? " and files" : ""} are here in the same folders as when it is on.`,
    );
  }
  if (info.leftOut && info.leftOut.length > 0) {
    lines.push("", "Left out for your role", ...info.leftOut.map((l) => `- ${l}`));
  }
  if (info.attachments) {
    lines.push("", `Files: ${info.attachments.count}, ${info.attachments.size} in all.`);
  }
  if (info.incomplete) {
    lines.push("", "NOT COMPLETE", `- ${info.incomplete}`);
  }
  lines.push("", "Files", ...fileLines(info.files), "", ...HOW_VALUES, "");
  return lines.join("\r\n");
}
