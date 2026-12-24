/**
 * Slice 12.5: labels and hints kept in one shared place (a label map in src/lib) and printed on a
 * screen that follows the company's own words. The map keeps the app's words, for Lira, emails and
 * the database's own reasons; a screen passes the text through `labelInWords` as it prints it.
 * Isomorphic.
 */
import { plainSay, type Say } from "./words";

/** Each shared label with its words in braces; with the braces off it is the label itself. */
export const LABEL_TEMPLATES: readonly string[] = [
  // Costs, Stores and Revenue.
  "{Site}",
  "Issue to {a site}",
  "Return from {a site}",
  "By {site}",
  // Equipment.
  "At {sites}",
  // Rota and mapping.
  "Not mapped to this {site}",
  "They work only at this {site} and these projects from their next shift. Their other {site} and project assignments close.",
  "Their current projects stay and these are added. Someone already at another {site} can't be added; choose Replace to move them.",
  // Timesheets.
  "Corrected, not approved: the {worker} disputes this day, open it to decide",
  "Disputed by the {worker}",
  // Payroll.
  "Pays the period up to the {worker}'s last day (prorated), with their approved days and leave. Add leave encashment or terminal benefits as a one-off earning with a reason.",
  "{A worker} the regular run missed",
  "Pays the {worker}'s full period from their pay rate, approved days and leave, as the regular run would have.",
  // Projects.
  "Work at {a site}: crews, materials and shifts.",
  "Deliverables with no {site}.",
  // People and team.
  "If the bank account is left out, the bank details the {employee} entered are discarded and they will need to type them again.",
  "Clients, {sites}, rotas and timesheets.",
  "Rotas, attendance, {sites} and projects.",
  // Letters: who gets one.
  "{Offices}",
  // Settings > App and features, Modules.
  "Your {employees}, their teams, leave and timesheets.",
  "Clients, contracts, invoices, money in and revenue. Turn it off if you only run your own {staff} at your own {branches}.",
];

const TEMPLATE_OF: ReadonlyMap<string, string> = new Map(
  LABEL_TEMPLATES.map((template) => [plainSay(template), template]),
);

/** A shared label in the company's words; any other text comes back as it is. */
export function labelInWords(text: string, say: Say): string {
  const template = TEMPLATE_OF.get(text);
  return template === undefined ? text : say(template);
}
