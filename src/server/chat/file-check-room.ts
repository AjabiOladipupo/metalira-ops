import "server-only";

/** Ends a check from anywhere inside it, with what the person is told. */
export class Refused extends Error {}
export const refuse = (message: string): never => {
  throw new Refused(message);
};

/**
 * Slice 14.4a: the memory one check may use, in bytes. A thread's own limit is on JavaScript values, not
 * on buffers, so every buffer and long string the check makes is taken from this first, and never given
 * back.
 */
export class Room {
  constructor(
    private left: number,
    private readonly message: string,
  ) {}
  take(bytes: number): void {
    this.left -= bytes;
    if (this.left < 0) refuse(this.message);
  }
}
