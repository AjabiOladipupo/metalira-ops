/**
 * What a refused form says about one field, only while the field still holds what was sent (slice
 * 13.7). Once the person changes it the message is about an old value: "How many people: 1 to 200"
 * under a 2 reads as if 2 were wrong. Nothing shows before the first save.
 */
export type RefusedForm = {
  ok: boolean;
  fieldErrors?: Partial<Record<string, string>>;
  values?: Partial<Record<string, string>>;
} | null;

export function fieldRefusal(state: RefusedForm, name: string, now: string): string | undefined {
  if (!state || state.ok) return undefined;
  const said = state.fieldErrors?.[name];
  // A choice not made isn't sent at all, so it counts as empty.
  return said && (state.values?.[name] ?? "") === now ? said : undefined;
}
