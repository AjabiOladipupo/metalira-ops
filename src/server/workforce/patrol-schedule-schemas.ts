import { z } from "zod";

import { parseClock, parseDays, parseMinutes, windowMinutes } from "@/lib/patrols/rounds";

/**
 * Input for a site's patrol rounds (slice L2.11). Flat strings keyed by the form's field names,
 * so `mutate()` puts each message under its field; Lira's card sends the same strings. The
 * database repeats every check (migration 20261205200000_patrol_schedules).
 *
 * - `days`: "1,2,3,4,5,6,7" (the form's ticked days, joined), or words ("every day", "Mon-Fri").
 * - `startTime`, `endTime`: "22:00" on the quarter hour; an end at or before the start is the
 *   next day.
 * - `everyMinutes`: 30 to 720, on the quarter hour; `graceMinutes`: 0 to 120, below the round.
 * - `checkpointIds`: "all", or the site's checkpoint ids joined with commas.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const isoDate = z
  .string()
  .trim()
  .refine((v) => {
    if (!ISO_DATE.test(v)) return false;
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Enter a date");

const joined = z.union([z.string(), z.array(z.string()).transform((v) => v.join(","))]);

const clock = (label: string) =>
  z
    .string()
    .trim()
    .transform((value, ctx) => {
      const parsed = parseClock(value);
      if (parsed === null || Number(parsed.slice(3)) % 15 !== 0) {
        ctx.addIssue({
          code: "custom",
          message: `Enter the ${label} on the quarter hour, like 22:00`,
        });
        return z.NEVER;
      }
      return parsed;
    });

const minutes = (message: string, min: number, max: number, step: number) =>
  z
    .string()
    .trim()
    .transform((value, ctx) => {
      const parsed = parseMinutes(value);
      if (parsed === null || parsed < min || parsed > max || parsed % step !== 0) {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      }
      return parsed;
    });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const setPatrolScheduleSchema = z
  .object({
    siteId: z.uuid("Choose a site"),
    effectiveFrom: isoDate,
    days: joined.transform((value, ctx) => {
      const parsed = parseDays(value);
      if (parsed === null) {
        ctx.addIssue({ code: "custom", message: "Tick at least one day" });
        return z.NEVER;
      }
      return parsed;
    }),
    startTime: clock("start"),
    endTime: clock("end"),
    everyMinutes: minutes("A round every 30 minutes to 12 hours, on the quarter hour", 30, 720, 15),
    graceMinutes: z
      .string()
      .trim()
      .optional()
      .default("15")
      .pipe(minutes("Grace is 0 to 120 minutes", 0, 120, 1)),
    checkpointIds: joined
      .optional()
      .default("all")
      .transform((value, ctx) => {
        const text = value.trim().toLowerCase();
        if (text === "" || text === "all") return null;
        const ids = [
          ...new Set(
            text
              .split(",")
              .map((v) => v.trim())
              .filter(Boolean),
          ),
        ];
        if (ids.length === 0 || ids.length > 200 || !ids.every((id) => UUID.test(id))) {
          ctx.addIssue({ code: "custom", message: "Choose the checkpoints, or all of them" });
          return z.NEVER;
        }
        return ids.sort();
      }),
  })
  .superRefine((data, ctx) => {
    if (data.graceMinutes >= data.everyMinutes) {
      ctx.addIssue({
        code: "custom",
        path: ["graceMinutes"],
        message: "Grace is shorter than the time between rounds",
      });
    }
    if (data.everyMinutes > windowMinutes(data)) {
      ctx.addIssue({
        code: "custom",
        path: ["everyMinutes"],
        message: "The window is shorter than one round",
      });
    }
  });

export type SetPatrolScheduleInput = z.output<typeof setPatrolScheduleSchema>;

export const stopPatrolScheduleSchema = z.object({
  siteId: z.uuid("Choose a site"),
  lastDay: isoDate,
});
