import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  COMPANY_EXPORTERS,
  EXPORT_PARTS_PER_DAY,
  EXPORT_PARTS_PER_HOUR,
  formatBytes,
} from "@/lib/data-export";
import { logAuditEvent } from "@/server/identity/audit";
import type { MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import {
  ExportLimitError,
  LEFT_OUT_BUCKETS,
  beginRefusal,
  loadExportObjects,
  type StorageObject,
} from "./company-export";
import { EXPORT_SECONDS, readObject, uniquePath } from "./write";
import { ZipStreamWriter, safeZipPath, type ZipSink } from "./zip-stream";

/**
 * The company's stored files in parts (slice 2.1), for a company whose files are more than one download
 * carries (2 GB). The database cuts them by the year each was stored, and a year into parts of about
 * 500 MB or 2,000 files, oldest first (`data_export_parts`); the tables come in the export without files.
 * The same people, checks and left-out stores as the company's export; its own limit. Every part has the
 * same folders, so unzipping them together gives one tree, and a README that names what it couldn't read.
 */

export const PART = /^\d{4}-\d{1,4}$/;

export interface FilePart {
  part: string;
  /** "2026, part 3", or "2026" when the year is one part. */
  label: string;
  files: number;
  sizeBytes: number;
}

/** The parts, oldest first; null when they can't be read. */
export async function loadFileParts(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<FilePart[] | null> {
  const { data, error } = await supabase.rpc("data_export_parts", {
    p_organisation_id: organisationId,
  });
  if (error) return null;
  const inYear = new Map<string, number>();
  for (const p of data ?? []) {
    const year = p.part.slice(0, 4);
    inYear.set(year, (inYear.get(year) ?? 0) + 1);
  }
  return (data ?? []).map((p) => {
    const [year, number] = p.part.split("-") as [string, string];
    return {
      part: p.part,
      label: (inYear.get(year) ?? 0) > 1 ? `${year}, part ${number}` : year,
      files: Number(p.files),
      sizeBytes: Number(p.size_bytes),
    };
  });
}

export const filePartInput = z.object({ part: z.string().regex(PART, "Choose one of the parts.") });

export interface FilePartPlan {
  exportId: string;
  part: string;
  companyName: string;
  objects: StorageObject[];
}

export const filePartSpec: MutationSpec<typeof filePartInput, FilePartPlan> = {
  schema: filePartInput,
  roles: COMPANY_EXPORTERS,
  area: "settings",
  run: async ({ supabase, organisationId, data }) => {
    const begun = await supabase.rpc("begin_data_export_part", {
      p_organisation_id: organisationId,
      p_part: data.part,
    });
    if (begun.error || !begun.data) {
      if (begun.error?.code === "MLDX4") {
        throw new ExportLimitError(
          `The files can be downloaded at most ${EXPORT_PARTS_PER_HOUR} parts an hour and ${EXPORT_PARTS_PER_DAY} a day. Try again later.`,
        );
      }
      throw beginRefusal(begun.error?.code, begun.error?.message);
    }
    const [org, objects] = await Promise.all([
      supabase.from("organisations").select("name").eq("id", organisationId).maybeSingle(),
      loadExportObjects(supabase, begun.data),
    ]);
    return {
      exportId: begun.data,
      part: data.part,
      companyName: org.data?.name ?? "the company",
      objects,
    };
  },
  event: ({ result }) => ({
    action: "data_export.files_part_started",
    entity: "data_exports",
    entityId: result.exportId,
    after: { part: result.part, files: result.objects.length },
  }),
};

export async function writeFilePart(
  ctx: {
    supabase: SupabaseClient<Database>;
    admin: SupabaseClient<Database>;
    organisationId: string;
    madeBy: string;
    plan: FilePartPlan;
    now?: () => number;
  },
  sink: ZipSink,
): Promise<{ files: number; missed: number }> {
  const now = ctx.now ?? Date.now;
  const started = now();
  const madeAt = new Date(started);
  const zip = new ZipStreamWriter(sink, madeAt);
  const taken = new Set<string>();
  const missed: string[] = [];
  let files = 0;
  let bytesIn = 0;
  for (const object of ctx.plan.objects) {
    const rest = object.name.slice(ctx.organisationId.length + 1);
    const path = uniquePath(taken, `files/${safeZipPath(object.bucket)}/${safeZipPath(rest)}`);
    if (now() - started > EXPORT_SECONDS * 1000) {
      missed.push(`${path}: not reached in time`);
      continue;
    }
    const bytes = await readObject(ctx.admin, object.bucket, object.name, ctx.organisationId);
    if (!bytes) {
      missed.push(`${path}: couldn't be read`);
      continue;
    }
    await zip.addEntry(path, [bytes], { compress: false });
    files += 1;
    bytesIn += bytes.length;
  }
  await zip.addEntry(
    `README-files-${ctx.plan.part}.txt`,
    [
      [
        `${ctx.plan.companyName}: files, part ${ctx.plan.part}`,
        "=".repeat(72),
        `Made ${madeAt.toISOString()} by ${ctx.madeBy} in Metalira.`,
        "",
        `Files: ${files} of ${ctx.plan.objects.length}, ${formatBytes(bytesIn)}, stored in ${ctx.plan.part.slice(0, 4)}.`,
        "Unzip every part into one folder to have them all. The records are in the export without files.",
        ...(missed.length > 0
          ? ["", "NOT COMPLETE: download this part again.", ...missed.map((m) => `- ${m}`)]
          : []),
        "",
        "Files left out of every part",
        ...LEFT_OUT_BUCKETS.map((b) => `- ${b}`),
        "",
      ].join("\r\n"),
    ],
    { compress: true },
  );
  await zip.finish();
  try {
    await logAuditEvent(ctx.supabase, {
      organisationId: ctx.organisationId,
      action: "data_export.files_part_finished",
      entity: "data_exports",
      entityId: ctx.plan.exportId,
      after: { part: ctx.plan.part, files, complete: missed.length === 0 },
    });
  } catch {
    // The start was audited; a failed finishing row never breaks the download.
  }
  return { files, missed: missed.length };
}
