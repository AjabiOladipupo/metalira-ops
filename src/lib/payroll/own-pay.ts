/**
 * Slice MC.1 (owner decision, 5 Dec 2026): a linked manager approves or releases a run that holds
 * their own pay only after ticking "This run includes my own pay". The database refuses without
 * it (MLPOA); this is that refusal as the person reads it.
 */
export const OWN_PAY_MESSAGE =
  'This run includes your own pay. Tick "This run includes my own pay" to go on.';

/** The tick box label on the approve and release forms. */
export const OWN_PAY_LABEL = "This run includes my own pay";
