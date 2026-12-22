export type MutationErrorCode = "unauthenticated" | "forbidden" | "invalid" | "failed";

/** A refused change, in words for the person. In its own file so the session can raise it too. */
export class MutationError extends Error {
  override name = "MutationError";
  constructor(
    readonly code: MutationErrorCode,
    message: string,
    readonly fieldErrors: Partial<Record<string, string>> = {},
    options?: { cause?: unknown; forModel?: string },
  ) {
    super(message, options);
    this.forModel = options?.forModel;
  }

  /** What Lira's model is told instead, when the message names people it shouldn't be sent. */
  readonly forModel: string | undefined;
}
