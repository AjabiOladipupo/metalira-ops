import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  CARD_TILT_DEG,
  FORM_TILT_DEG,
  MAX_TILT_DEG,
  SURFACE_SELECTOR,
  pointerShare,
  tiltFor,
} from "@/components/effects/effects";
import { EffectsScript, effectsLevel, effectsScript } from "@/components/effects/effects-script";

/** Slice LP.2: the shared effects layer and the lite-mode check. */
describe("effects level", () => {
  it("is off with reduced motion, whatever the device", () => {
    expect(effectsLevel({ reducedMotion: true, deviceMemory: 16, hardwareConcurrency: 16 })).toBe(
      "off",
    );
  });

  it("is lite on low memory, few cores or Save-Data", () => {
    expect(effectsLevel({ reducedMotion: false, deviceMemory: 4, hardwareConcurrency: 8 })).toBe(
      "lite",
    );
    expect(effectsLevel({ reducedMotion: false, deviceMemory: 8, hardwareConcurrency: 4 })).toBe(
      "lite",
    );
    expect(effectsLevel({ reducedMotion: false, saveData: true })).toBe("lite");
  });

  it("is full otherwise, including when the browser doesn't say", () => {
    expect(effectsLevel({ reducedMotion: false, deviceMemory: 8, hardwareConcurrency: 8 })).toBe(
      "full",
    );
    expect(effectsLevel({ reducedMotion: false })).toBe("full");
  });

  it("the inline script sets the attribute before paint and never throws", () => {
    expect(renderToStaticMarkup(<EffectsScript />)).toContain("<script>");
    expect(effectsScript).toContain('setAttribute("data-effects"');
    expect(effectsScript).toMatch(/^\(function\(\)\{try\{/);
  });
});

describe("tilt", () => {
  it("leans toward the pointer, never past the limit", () => {
    expect(tiltFor(0.5, 0.5)).toEqual({ rx: 0, ry: 0 });
    expect(tiltFor(1, 0)).toEqual({ rx: MAX_TILT_DEG, ry: MAX_TILT_DEG });
    expect(tiltFor(0, 1, CARD_TILT_DEG)).toEqual({ rx: -CARD_TILT_DEG, ry: -CARD_TILT_DEG });
    expect(Math.abs(tiltFor(0, 0, FORM_TILT_DEG).rx)).toBeLessThanOrEqual(1);
  });

  it("clamps the pointer share to the box", () => {
    expect(pointerShare(-50, 500, { left: 0, top: 0, width: 100, height: 100 })).toEqual({
      sx: 0,
      sy: 1,
    });
    expect(pointerShare(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toEqual({
      sx: 0.5,
      sy: 0.5,
    });
  });

  it("app cards are only those inside the app frame, never controls or dashed boxes", () => {
    expect(SURFACE_SELECTOR).toContain(".fx-app");
    expect(SURFACE_SELECTOR).toContain(":not(.border-dashed,[data-slot],[data-no-fx])");
  });
});
