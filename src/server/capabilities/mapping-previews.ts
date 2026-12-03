import "server-only";

import { lagosToday } from "@/lib/dates";
import { mappingChanges, type MappingSnapshot } from "@/lib/mapping";
import { decodeLineManager } from "@/lib/people";
import type { ManagerRole } from "@/lib/roles";
import { MutationError } from "@/server/identity/mutate";
import {
  loadMappingTargets,
  loadPeopleDirectory,
  loadWorkerFormOptions,
} from "@/server/people/people-data";
import type { saveMappingSchema } from "@/server/people/schemas";

import type { PreviewFn } from "./types";

/**
 * Preview for saving one employee's mapping (slice L2.5, owner decision 2): the department, line
 * manager, site and projects before and after, by the names the mapping panel shows ("Apapa
 * Warehouse 1 · Greenfield Foods"), so two sites with the same name read apart. The same reads
 * the People screen uses, with the person's own client. Names only; no personal data.
 */
export const previewSaveMapping: PreviewFn<typeof saveMappingSchema> = async (ctx) => {
  const { data } = ctx;
  const role = ctx.role as ManagerRole;
  const directory = await loadPeopleDirectory(
    ctx.supabase,
    ctx.organisationId,
    lagosToday(),
    {},
    role,
  );
  const row = directory.everyone.find((p) => p.id === data.workerId);
  if (!row) throw new MutationError("invalid", "That employee wasn't found.");
  if (row.status !== "active") {
    return { summary: `${row.name} has left, so their mapping can't change.`, changes: [] };
  }
  const [options, targets] = await Promise.all([
    loadWorkerFormOptions(ctx.supabase, ctx.organisationId, row.id),
    loadMappingTargets(ctx.supabase, ctx.organisationId, [...row.siteIds, ...row.projectIds]),
  ]);
  const departmentName = new Map(options.departments.map((o) => [o.value, o.label]));
  const lineManagerName = new Map(options.lineManagers.map((o) => [o.value, o.label]));
  const siteName = new Map(targets.sites.map((o) => [o.value, o.label]));
  const projectName = new Map(targets.projects.map((o) => [o.value, o.label]));

  const snapshot = (m: {
    departmentId: string | null;
    lineManager: string;
    siteIds: readonly string[];
    projectIds: readonly string[];
  }): MappingSnapshot => {
    const lm = decodeLineManager(m.lineManager);
    const lmId = lm.lineManagerWorkerId ?? lm.lineManagerMembershipId;
    return {
      department: m.departmentId
        ? { id: m.departmentId, name: departmentName.get(m.departmentId) ?? "A department" }
        : null,
      lineManager: lmId
        ? {
            kind: lm.lineManagerWorkerId ? "worker" : "membership",
            id: lmId,
            name: lineManagerName.get(m.lineManager) ?? null,
          }
        : null,
      sites: m.siteIds.map((id) => ({ id, name: siteName.get(id) ?? "A site" })),
      projects: m.projectIds.map((id) => ({ id, name: projectName.get(id) ?? "A project" })),
    };
  };
  const before = snapshot(row);
  const after = snapshot({
    departmentId: data.departmentId ?? null,
    lineManager: data.lineManagerWorkerId
      ? `w:${data.lineManagerWorkerId}`
      : data.lineManagerMembershipId
        ? `m:${data.lineManagerMembershipId}`
        : "",
    siteIds: data.siteId ? [data.siteId] : [],
    projectIds: data.projectIds,
  });
  const changes = mappingChanges(before, after);
  if (changes.length === 0) {
    return { summary: `Nothing changes for ${row.name}.`, changes: [] };
  }
  const assignments = changes.some((c) => c.field === "Site" || c.field === "Projects");
  return {
    summary: `Changes ${row.name}'s ${changes.map((c) => c.field.toLowerCase()).join(", ")}.${
      assignments ? " Site and project changes start from their next shift." : ""
    }`,
    changes: [
      { label: "Employee", after: `${row.name} · ${row.staffId}` },
      ...changes.map((c) => ({ label: c.field, before: c.before, after: c.after })),
    ],
  };
};
