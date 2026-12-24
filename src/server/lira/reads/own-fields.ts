import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { chartTree, type ChartNode } from "@/lib/own-fields";
import { nameKey } from "@/server/capabilities/ops-card-data";
import { loadOrgChart } from "@/server/people/own-fields";
import type { Database } from "@/types/db";

/**
 * Lira's two reads of slice 2.5, each about one person by name: what the company's own fields say
 * about them, and who reports to whom. The person comes from the asker's own org chart, so a line
 * manager finds only their team, themselves and the people above them.
 *
 * HR-only fields never reach Lira, whoever asks: the database read leaves them out
 * (public.person_open_fields), and nothing here says that any exist.
 */

type Client = SupabaseClient<Database>;

export const LISTED_REPORTS = 30;

export const personNameInput = z.object({
  name: z.string().min(2).max(120).describe("The person's name, as the question says it."),
});

/** One person of that name on the asker's chart, or a sentence for the model. */
function findPerson(nodes: readonly ChartNode[], name: string): ChartNode | string {
  const key = nameKey(name);
  const exact = nodes.filter((n) => nameKey(n.name) === key);
  const found = exact.length > 0 ? exact : nodes.filter((n) => nameKey(n.name).includes(key));
  if (found.length === 1) return found[0]!;
  if (found.length === 0) return `Nobody called ${name} is on the org chart this person sees.`;
  return `More than one person matches ${name}: ${found
    .slice(0, 5)
    .map((n) => [n.name, n.title].filter(Boolean).join(", "))
    .join("; ")}. Ask which one.`;
}

export interface OwnFieldsAnswer {
  person: string | null;
  details: { field: string; answer: string }[];
  note?: string;
}

export async function loadOwnFieldsForLira(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof personNameInput>,
): Promise<OwnFieldsAnswer> {
  const { nodes } = await loadOrgChart(supabase, organisationId);
  const person = findPerson(nodes, input.name);
  if (typeof person === "string") return { person: null, details: [], note: person };
  if (!person.id.startsWith("w:")) {
    return { person: person.name, details: [], note: "They are not on the employee list." };
  }
  const { data, error } = await supabase.rpc("person_open_fields", {
    p_organisation_id: organisationId,
    p_worker_id: person.id.slice(2),
  });
  if (error) throw new Error(`Could not read the person's details (${error.code})`);
  const details = (data ?? []).map((f) => ({ field: f.name, answer: f.value }));
  return {
    person: person.name,
    details,
    ...(details.length === 0
      ? { note: "No answers to show. Some details may only be on the person's page." }
      : {}),
  };
}

export interface ReportsToAnswer {
  person: string | null;
  jobTitle: string | null;
  department: string | null;
  reportsTo: string | null;
  directReports: string[];
  moreReports: number;
  note?: string;
}

export async function loadReportsToForLira(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof personNameInput>,
): Promise<ReportsToAnswer> {
  const chart = await loadOrgChart(supabase, organisationId);
  const person = findPerson(chart.nodes, input.name);
  if (typeof person === "string") {
    return {
      person: null,
      jobTitle: null,
      department: null,
      reportsTo: null,
      directReports: [],
      moreReports: 0,
      note: person,
    };
  }
  const tree = chartTree(chart.nodes);
  const parent = tree.parentOf.get(person.id);
  const reports = tree.children.get(person.id) ?? [];
  // For a line manager, others' teams are not theirs to see: say so rather than "nobody".
  const partial = chart.scope === "team" && person.id !== chart.me;
  return {
    person: person.name,
    jobTitle: person.title,
    department: person.department,
    reportsTo: chart.nodes.find((n) => n.id === parent)?.name ?? null,
    directReports: reports.slice(0, LISTED_REPORTS).map((n) => n.name),
    moreReports: Math.max(0, reports.length - LISTED_REPORTS),
    ...(partial
      ? { note: "This person sees only their own team, so others under this name aren't listed." }
      : parent === undefined
        ? { note: "No line manager is set, or that person has left." }
        : {}),
  };
}
