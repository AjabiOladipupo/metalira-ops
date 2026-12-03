import type { ReactNode } from "react";

import { TOO_MANY_ROWS_MESSAGE, TooManyRowsError } from "@/server/supabase/read-all";

/**
 * Renders a screen whose reads must see every row (slice 6.10). When one refuses because there are
 * more rows than it will read at once (`TooManyRowsError`), the screen says so in plain words
 * instead of failing with an error page; any other error is thrown as before.
 */
export async function OrTooManyRows({ render }: { render: () => Promise<ReactNode> }) {
  try {
    return await render();
  } catch (error) {
    if (!(error instanceof TooManyRowsError)) throw error;
    return (
      <p
        role="status"
        data-testid="too-many-rows"
        className="mx-4 my-6 rounded-xl border border-line p-4 text-sm text-fg-muted md:mx-8"
      >
        {TOO_MANY_ROWS_MESSAGE}
      </p>
    );
  }
}
