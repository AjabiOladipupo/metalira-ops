import { parentLabel, type DepartmentRef } from "@/lib/departments";

import { NotSet } from "./display";

/** A person's department on the People lists, with what it sits under below it (slice 12.6). */
export function DepartmentCell({ path }: { path: readonly DepartmentRef[] }) {
  const own = path.at(-1);
  if (!own) return <NotSet />;
  const under = parentLabel(path);
  return under ? (
    <span className="flex flex-col">
      <span>{own.name}</span>
      <span className="text-xs text-fg-muted">
        <span className="sr-only">under </span>
        {under}
      </span>
    </span>
  ) : (
    own.name
  );
}
