import type { TestContext } from "vitest";

/** Skips this test and says why, here and in CI's summary. One that returned early would pass. */
export function checkedNothing(ctx: TestContext, why: string): never {
  const said = `CHECKED NOTHING: ${why}`;
  if (process.env.GITHUB_ACTIONS) console.log(`::warning title=${said}::${ctx.task.name}`);
  else console.warn(`${said}: ${ctx.task.name}`);
  return ctx.skip(said);
}

/**
 * A leave request lies inside one calendar year, starts today or later, and next year's opens on
 * 1 January (MLLQ8). So in the last days of December some requests can't be made at all, and what
 * they would test can't run. Keep `last` as near to today as the test allows.
 */
export function needsLeaveRoom(ctx: TestContext, today: string, last: string, first = today): void {
  const year = today.slice(0, 4);
  if (last.slice(0, 4) === year && first.slice(0, 4) === year) return;
  checkedNothing(ctx, `no room for leave from ${first} to ${last} inside ${year}`);
}
