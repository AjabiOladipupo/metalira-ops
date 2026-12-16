/**
 * Picks the effects level before first paint (slice LP.2) and marks <html data-effects>:
 * - "off" with reduced motion: nothing moves (glass and soft shadows stay);
 * - "lite" on a low-memory or few-core device (`deviceMemory` or `hardwareConcurrency` 4 or
 *   less) or with Save-Data on: no backdrop blur, no tilt, no glow; soft shadows stay;
 * - "full" otherwise.
 * src/app/effects.css keys on it; without the script the page shows the static look.
 */
export function effectsLevel(env: {
  reducedMotion: boolean;
  deviceMemory?: number;
  hardwareConcurrency?: number;
  saveData?: boolean;
}): "full" | "lite" | "off" {
  if (env.reducedMotion) return "off";
  const low = (n: number | undefined) => typeof n === "number" && n > 0 && n <= 4;
  if (low(env.deviceMemory) || low(env.hardwareConcurrency) || env.saveData) return "lite";
  return "full";
}

export const effectsScript = `(function(){try{
var n=navigator,c=n.connection,m=matchMedia("(prefers-reduced-motion: reduce)").matches;
var low=function(v){return typeof v==="number"&&v>0&&v<=4;};
document.documentElement.setAttribute("data-effects",m?"off":(low(n.deviceMemory)||low(n.hardwareConcurrency)||(c&&c.saveData))?"lite":"full");
}catch(e){}})();`;

export function EffectsScript() {
  return <script dangerouslySetInnerHTML={{ __html: effectsScript }} />;
}
