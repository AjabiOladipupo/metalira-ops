import { Effects } from "./effects";
import { Intro } from "./intro";

/** The classes and attribute for an entry page's outer frame (slice LP.2). */
export const ENTRY_FRAME = "fx-entry fx-figures";

/**
 * The landing's look behind a signed-out entry page (slice LP.2): the loading screen on the first
 * visit in a session, the fixed roster dots and grey pools, the cursor glow over the whole frame
 * (the frame carries `data-glow`) and the shared pointer layer. Place it first inside a frame with
 * `ENTRY_FRAME`.
 */
export function EntryBackdrop() {
  return (
    <>
      <Intro />
      <div aria-hidden="true" className="fx-backdrop" />
      <div aria-hidden="true" className="cursor-glow -z-10">
        <div className="dot-field absolute inset-0" />
      </div>
      <Effects />
    </>
  );
}
