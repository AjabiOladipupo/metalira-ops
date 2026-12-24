import { formatDate, todayIn } from "@/lib/dates";
import type { PiiField } from "@/lib/mask";
import { formatNaira } from "@/lib/money";
import type { Say } from "@/lib/words";

import {
  EVENTS,
  HISTORY_FIELDS,
  PARTS,
  WRITTEN_BY_APP,
  type FieldType,
  type PartWords,
  type RefKind,
} from "./words";

/**
 * Slice 2.6b: one line of the log in plain words. Pure, and the only code that turns a stored value into
 * something shown: a value is shown when its field is listed for that table or event (words.ts), else the
 * field is only named, or counted as "other details". Runs on the server: before and after never reach
 * the browser.
 */

export interface HistoryRow {
  id: string;
  at: string;
  actorId: string | null;
  channel: string;
  action: string;
  entity: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
}

/** Names by kind and id, as the reader may see them (RLS); one missing, or hidden from them, reads "not shown". */
export type Names = ReadonlyMap<string, string>;
export const nameKey = (kind: RefKind, id: string): string => `${kind}:${id}`;

export interface HistoryLine {
  id: string;
  at: string;
  /** Who did it: a name, "Metalira support" or "The app". */
  who: string;
  /** How it came in, when not the manager app: "with Lira", "in the worker app", "from a file". */
  via: string | null;
  /** What they did, after the name. */
  did: string;
  /** The person `did` already names, and where in it: the page links it there and doesn't repeat it. */
  person?: { workerId: string; from: number; to: number };
  /** Who or what it is about, each once. */
  about: { label: string; name: string; workerId?: string }[];
  /** "Department: Night to Day", "Phone: changed". */
  details: { label: string; text: string }[];
  reason: string | null;
}

type Doc = Record<string, unknown>;
const isDoc = (v: unknown): v is Doc => typeof v === "object" && v !== null && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF_KINDS: ReadonlySet<string> = new Set<RefKind>([
  "worker",
  "user",
  "member",
  "department",
  "site",
  "client",
  "contract",
  "post",
  "project",
  "phase",
  "task",
  "leaveType",
  "certificateType",
  "documentType",
  "pattern",
  "customRole",
  "costCategory",
  "store",
  "item",
  "invoice",
]);
const isRef = (type: FieldType): type is RefKind => REF_KINDS.has(type);

/** Fields the app keeps for itself: a change to one of these alone is no news to anyone. */
const OWN_FIELDS =
  /^(id|organisation_id|currency|created_at|created_by|updated_at|updated_by|.*_sha256|sha256|size_bytes|storage_path|file_path|payload_hash|seq|sort_order|position|.*_notified_at|notified_at|reminded_at|setup_step|setup_completed_at|staff_parts_used|worker_id|entity_id)$/;

/** Who or what a row is about, read from these fields in this order. */
const ABOUT: readonly (readonly [field: string, label: string, kind: RefKind])[] = [
  ["worker_id", "Person", "worker"],
  ["user_id", "Person", "user"],
  ["client_id", "Client", "client"],
  ["contract_id", "Contract", "contract"],
  ["site_id", "{Site}", "site"],
  ["project_id", "Project", "project"],
  ["invoice_id", "Invoice", "invoice"],
];

/** The table whose own row an event or change is about. */
const ENTITY_REF: Readonly<Record<string, readonly [label: string, kind: RefKind]>> = {
  workers: ["Person", "worker"],
  profiles: ["Person", "user"],
  clients: ["Client", "client"],
  contracts: ["Contract", "contract"],
  sites: ["{Site}", "site"],
  projects: ["Project", "project"],
  invoices: ["Invoice", "invoice"],
  posts: ["Post", "post"],
  departments: ["Department", "department"],
};

export function partWords(entity: string, before: unknown, after: unknown): PartWords | null {
  const kind = (isDoc(after) ? after.kind : undefined) ?? (isDoc(before) ? before.kind : undefined);
  return (entity === "sites" && kind === "office" ? PARTS["sites:office"] : PARTS[entity]) ?? null;
}

const listed = (fields: string | undefined): ReadonlySet<string> =>
  new Set(fields ? fields.split(" ") : []);

/** Every id a row needs a name for. */
export function refsOf(row: HistoryRow): { kind: RefKind; id: string }[] {
  const out: { kind: RefKind; id: string }[] = [];
  const add = (kind: RefKind, id: unknown) => {
    if (typeof id === "string" && UUID.test(id)) out.push({ kind, id });
  };
  const own = ENTITY_REF[row.entity];
  if (own) add(own[1], row.entityId);
  const shown = new Set([
    ...listed(partWords(row.entity, row.before, row.after)?.fields),
    ...listed(EVENTS[row.action]?.fields),
  ]);
  for (const doc of [row.before, row.after]) {
    if (!isDoc(doc)) continue;
    for (const [field, , kind] of ABOUT) add(kind, doc[field]);
    for (const field of shown) {
      const type = HISTORY_FIELDS[field]?.[1];
      if (type && isRef(type)) add(type, doc[field]);
    }
  }
  return out;
}

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const spaced = (value: string) => value.replaceAll("_", " ");

/** Codes that don't read as words once their underscores are gone. */
const CHOICES: Readonly<Record<string, string>> = {
  pay: "everyone who sees pay",
  hr: "HR",
  ops_manager: "operations manager",
  super_admin: "super admin",
  off: "off",
  oneoff: "once",
};

const REPORTS: Readonly<Record<string, string>> = {
  service_report: "client service report",
  accountant_pack: "accountant pack",
};
const NUMBERS: Readonly<Record<PiiField, string>> & Readonly<Record<string, string>> = {
  nin: "NIN",
  bank_account: "bank account number",
  rsa_pin: "pension number (RSA PIN)",
  certificate_number: "certificate number",
};

function dateTime(iso: string, zone: string): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
  return `${formatDate(todayIn(zone, at))}, ${time}`;
}

const whole = (value: unknown): bigint | null => {
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d{1,18}$/.test(value)) return BigInt(value);
  return null;
};

/** A stored value in words, or null when it isn't the shape its field should hold (then: "changed"). */
export function valueText(
  type: FieldType,
  value: unknown,
  names: Names,
  zone: string,
): string | null {
  if (value === null || value === undefined || value === "") return "none";
  if (isRef(type)) {
    return typeof value === "string" ? (names.get(nameKey(type, value)) ?? "not shown") : null;
  }
  switch (type) {
    case "text":
      return typeof value === "string" || typeof value === "number"
        ? String(value).replace(/\s+/g, " ").trim().slice(0, 200)
        : null;
    case "choice":
      if (typeof value !== "string" || !/^[a-z0-9_ -]{1,60}$/i.test(value)) return null;
      return CHOICES[value] ?? spaced(value);
    // The fixed lists and shapes a row anybody could type may show: nothing else passes.
    case "month": {
      const month = typeof value === "string" ? /^20\d{2}-(0[1-9]|1[0-2])$/.exec(value) : null;
      return month ? formatDate(`${month[0]}-01`).replace(/^1 /, "") : null;
    }
    case "report":
      return typeof value === "string" && Object.hasOwn(REPORTS, value) ? REPORTS[value]! : null;
    case "number_kind":
      return typeof value === "string" && Object.hasOwn(NUMBERS, value) ? NUMBERS[value]! : null;
    case "file_part":
      return typeof value === "string" && /^\d{4}-\d{1,4}$/.test(value) ? value : null;
    // Names only the database's own events hold.
    case "names":
      return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string")
        ? value
            .map((v) => (v as string).slice(0, 60))
            .join(", ")
            .slice(0, 300)
        : null;
    case "seen_by":
      return value === "hr" ? "HR only" : value === "open" ? "managers and the person" : null;
    case "yes":
      return typeof value === "boolean" ? (value ? "yes" : "no") : null;
    case "date":
      return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? formatDate(value)
        : null;
    case "time":
      return typeof value === "string" ? dateTime(value, zone) : null;
    case "clock":
      return typeof value === "string" && /^\d{2}:\d{2}/.test(value) ? value.slice(0, 5) : null;
    case "naira": {
      const kobo = whole(value);
      return kobo === null ? null : formatNaira(kobo);
    }
    case "bps":
    case "percent": {
      const n = typeof value === "number" ? value : Number(value);
      return Number.isFinite(n) ? `${type === "bps" ? n / 100 : n}%` : null;
    }
    case "milli": {
      const n = whole(value);
      return n === null ? null : (Number(n) / 1000).toLocaleString("en-NG");
    }
    case "minutes": {
      const n = whole(value);
      if (n === null) return null;
      const minutes = Number(n);
      return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
    }
    case "number":
      if (Array.isArray(value)) return String(value.length);
      return typeof value === "number" ||
        (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value))
        ? Number(value).toLocaleString("en-NG", { useGrouping: Number(value) >= 10_000 })
        : null;
    case "days":
      return Array.isArray(value) && value.every((d) => typeof d === "number" && DAY_NAMES[d - 1])
        ? value.map((d) => DAY_NAMES[(d as number) - 1]).join(", ")
        : typeof value === "number"
          ? String(value)
          : null;
    case "list": {
      const items = Array.isArray(value) ? value : isDoc(value) ? Object.keys(value) : null;
      return items && items.every((v) => typeof v === "string" && /^[a-z0-9_ ]{1,60}$/i.test(v))
        ? items.map((v) => CHOICES[v as string] ?? spaced(v as string)).join(", ") || "none"
        : null;
    }
  }
  return null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const VIA: Readonly<Record<string, string>> = {
  lira: "with Lira",
  worker_app: "in the worker app",
  import: "from a file",
};

const possessive = (name: string) => `${name}${name.endsWith("s") ? "'" : "'s"}`;

export function describeRow(
  row: HistoryRow,
  { names, say, zone }: { names: Names; say: Say; zone: string },
): HistoryLine {
  const before = isDoc(row.before) ? row.before : {};
  const after = isDoc(row.after) ? row.after : {};
  const event = EVENTS[row.action];
  const words = partWords(row.entity, row.before, row.after);
  // Only what the database wrote is told as fact. A manager's session may write the app's own events by
  // hand, so one about anything but that login's own act is its sentence alone, and one nobody listed says nothing.
  const said = event !== undefined && WRITTEN_BY_APP[row.action] === "said";
  const own = event !== undefined && WRITTEN_BY_APP[row.action] === "own";
  const op = /\.(insert|update|delete)$/.exec(row.action)?.[1];
  const label = (field: string) => say(HISTORY_FIELDS[field]?.[0] ?? "Other details");

  // What it is about.
  const about: HistoryLine["about"] = [];
  const put = (text: string, name: string | undefined, workerId?: string) => {
    if (name && !about.some((a) => a.name === name)) {
      about.push(workerId ? { label: say(text), name, workerId } : { label: say(text), name });
    }
  };
  const table = ENTITY_REF[row.entity];
  if (table && row.entityId) {
    const name = names.get(nameKey(table[1], row.entityId));
    put(table[0], name, table[1] === "worker" && name ? row.entityId : undefined);
  }
  // Not from an event anybody could type: the name would be theirs to choose.
  const ownName = words?.named && !own ? (after[words.named] ?? before[words.named]) : undefined;
  if (
    typeof ownName === "string" &&
    ownName &&
    !(table && row.entityId && names.has(nameKey(table[1], row.entityId)))
  ) {
    put("Name", ownName);
  }
  for (const [field, text, kind] of ABOUT) {
    const id = after[field] ?? before[field];
    if (typeof id !== "string") continue;
    const name = names.get(nameKey(kind, id));
    put(text, name, kind === "worker" && name ? id : undefined);
  }

  // The fields, values only where listed.
  const details: HistoryLine["details"] = [];
  let others = false;
  let onlyShown: { field: string; from: string; to: string } | null = null;
  if (event) {
    for (const field of listed(event.fields)) {
      // Its name is said above; a new one is told as a change.
      if (field === words?.named && !own && (before[field] ?? after[field]) === after[field])
        continue;
      if (!(field in after) && !(field in before)) continue;
      const type = HISTORY_FIELDS[field]![1];
      const to = valueText(type, after[field], names, zone);
      const was = field in before ? valueText(type, before[field], names, zone) : null;
      if (was !== null && to !== null && was !== to) {
        details.push({ label: label(field), text: `${was} to ${to}` });
      } else if (to !== null && to !== "none") details.push({ label: label(field), text: to });
    }
  } else {
    const shown = listed(op === "insert" ? (words?.start ?? words?.fields) : words?.fields);
    const fields = [...new Set([...shown, ...Object.keys(before), ...Object.keys(after)])];
    for (const field of fields) {
      if (OWN_FIELDS.test(field) && !shown.has(field)) continue;
      const changed = op === "update" ? !same(before[field], after[field]) : false;
      if (op === "update" && !changed) continue;
      const known = HISTORY_FIELDS[field];
      if (op !== "update") {
        // Added or removed: the listed values it had, and nothing about the rest. What the line above
        // already names, and a plain "no" or ₦0.00, would only fill the page.
        if (!shown.has(field) || !known) continue;
        const doc = op === "delete" ? before : after;
        if (field === words?.named || doc[field] === false) continue;
        if (row.entity === "workers" && /^(first|last)_name$/.test(field) && about.length > 0)
          continue;
        if (known[1] === "naira" && whole(doc[field]) === 0n) continue;
        const text = valueText(known[1], doc[field], names, zone);
        if (text !== null && text !== "none") details.push({ label: label(field), text });
        continue;
      }
      if (!known) {
        others = true;
        continue;
      }
      const from = shown.has(field) ? valueText(known[1], before[field], names, zone) : null;
      const to = shown.has(field) ? valueText(known[1], after[field], names, zone) : null;
      if (from === null || to === null) details.push({ label: label(field), text: "changed" });
      else {
        details.push({ label: label(field), text: `${from} to ${to}` });
        onlyShown = { field, from, to };
      }
    }
    // A change always says that something changed, also when it is only a counter of the app's own.
    if (others || (op === "update" && details.length === 0))
      details.push({ label: "Other details", text: "changed" });
  }

  // Nor who such a line is about, or its reason.
  const untold = said || (!event && !op);
  let did: string;
  const known = about.find((a) => a.workerId);
  const person = known?.name;
  let link: HistoryLine["person"];
  if (event) did = say(event.did);
  else if (!op) {
    did = "wrote a line the app has no words for";
    details.length = 0;
    details.push({ label: "Details", text: "changed" });
  } else if (!words) {
    // A table nobody wrote words for yet: never its values, never its field names.
    did =
      op === "insert"
        ? "added a record"
        : op === "delete"
          ? "removed a record"
          : "changed a record";
    details.length = 0;
    details.push({ label: "Details", text: "changed" });
  } else if (
    row.entity === "workers" &&
    op === "update" &&
    person &&
    details.length === 1 &&
    onlyShown
  ) {
    // "changed Musa's department from Night to Day"
    did = `changed ${possessive(person)} ${label(onlyShown.field).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())} from ${onlyShown.from} to ${onlyShown.to}`;
    details.length = 0;
  } else if (row.entity === "workers" && op === "update" && person) {
    did = say`changed ${possessive(person)} record`;
  } else {
    const thing = say(words.thing);
    did =
      op === "insert"
        ? words.added
          ? say(words.added)
          : `added ${thing}`
        : op === "delete"
          ? words.removed
            ? say(words.removed)
            : `removed ${thing}`
          : words.changed
            ? say(words.changed)
            : `changed ${thing}`;
  }

  if (known?.workerId && row.entity === "workers" && op === "update" && !untold) {
    const from = "changed ".length;
    link = { workerId: known.workerId, from, to: from + known.name.length };
  }

  const who =
    row.channel === "metalira_support"
      ? "Metalira support"
      : row.actorId
        ? (names.get(nameKey("user", row.actorId)) ?? "Someone no longer in the app")
        : "The app";
  // The words typed with it: the log's own reason, or the row's, where the table shows it.
  const typed = row.reason ?? (listed(words?.fields).has("reason") ? after.reason : null);
  return {
    id: row.id,
    at: row.at,
    who,
    via: VIA[row.channel] ?? null,
    did,
    ...(link ? { person: link } : {}),
    about: untold ? [] : about,
    details: said ? [] : details,
    // Support's own rows carry only its name there.
    reason:
      !untold &&
      (!own || row.action === "pii.reveal") &&
      typeof typed === "string" &&
      typed.trim() &&
      typed.trim() !== who
        ? typed.trim().slice(0, 1000)
        : null,
  };
}

/** "3 Jan 2027, 10:14", in the company's time. */
export function historyTime(at: string, zone: string): string {
  return dateTime(at, zone) ?? "";
}
