/** How long one part of the morning brief may take before the brief goes on without it. */
export const BRIEF_READ_MS = 5_000;

/** `run`'s answer, or a refusal once `ms` have passed: one slow read never holds up a page. */
export async function within<T>(run: () => Promise<T>, ms = BRIEF_READ_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error("A read took too long");
      error.name = "TimedOut";
      reject(error);
    }, ms);
  });
  try {
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** One part of a brief: `undefined` when it isn't this person's, `null` when it couldn't be read. */
export async function part<T>(
  mine: boolean,
  name: string,
  run: () => Promise<T>,
  ms?: number,
): Promise<T | null | undefined> {
  if (!mine) return undefined;
  try {
    return await within(run, ms);
  } catch (error) {
    // The part and the error's name only: a database message can hold a person's details.
    console.error(`brief.read_failed: ${name} ${error instanceof Error ? error.name : "unknown"}`);
    return null;
  }
}
