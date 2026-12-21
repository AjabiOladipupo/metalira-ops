/** What the details-link Server Actions return to `useActionState`. Types only, client safe. */

export type DetailLinkActionState = {
  ok: boolean;
  /** One sentence after a change ("Link emailed to Ada. It works for 7 days."). */
  message?: string;
  /** One sentence above the button, for problems that belong to no single field. */
  formError?: string;
  /** First message per field, keyed by the input's name. */
  fieldErrors?: Partial<Record<string, string>>;
  /** What was typed, to refill the public form after a refusal. Never personal numbers. */
  values?: Partial<Record<string, string>>;
  /**
   * The link, shown once to the person who asked for it, so they can paste it into their own
   * message (Metalira sends no SMS or WhatsApp). It is not stored anywhere and can't be shown
   * again: asking for a new link makes a new one and stops this one.
   */
  link?: string;
  /** The date the link stops working, for the sentence beside it. */
  linkExpires?: string;
} | null;
