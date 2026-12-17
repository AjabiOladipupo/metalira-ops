/**
 * The loading screen (slices LP.1 and LP.2): the dot-roster mark fills in dot by dot, the wordmark fades in
 * under it, then the layer fades, in about 4 seconds (owner, 17 Dec 2026: "make it like 3-5 seconds"). Any key
 * or tap skips it. Only on the first landing or entry page (sign-in, sign-up, invites, the admin sign-in, legal pages, 404) a browser opens in a session, never with reduced
 * motion. The page is server-rendered underneath and stays in the DOM; the layer is fixed (no
 * layout shift), aria-hidden, lets every click through and holds nothing focusable.
 *
 * The tiny script runs while the HTML is parsed, before the layer paints: it marks <html> with
 * `data-intro` (which shows the layer, src/app/effects.css) and clears the mark
 * after the animation, so a later client-side visit never replays it.
 */
export const INTRO_SESSION_KEY = "metalira:intro-seen";

/** How long the layer stays, in ms; matches the fade-out end in src/app/effects.css. */
export const INTRO_MS = 4100;

export const introScript = `(function(){try{
var h=document.documentElement;
if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
var k=${JSON.stringify(INTRO_SESSION_KEY)};
try{if(sessionStorage.getItem(k))return;sessionStorage.setItem(k,"1");}catch(e){return;}
h.setAttribute("data-intro","");
var done=function(){h.removeAttribute("data-intro");removeEventListener("keydown",done,true);removeEventListener("pointerdown",done,true);};
addEventListener("keydown",done,true);
addEventListener("pointerdown",done,true);
setTimeout(done,${INTRO_MS});
}catch(e){}})();`;

/** The mark's eight shapes, in the order they fill. */
const SHAPES = [
  { kind: "circle", cx: 5, cy: 5 },
  { kind: "circle", cx: 14, cy: 5 },
  { kind: "circle", cx: 23, cy: 5 },
  { kind: "circle", cx: 5, cy: 14 },
  { kind: "bar" },
  { kind: "circle", cx: 5, cy: 23 },
  { kind: "circle", cx: 14, cy: 23 },
  { kind: "circle", cx: 23, cy: 23 },
] as const;

export function Intro() {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: introScript }} />
      <div className="intro" aria-hidden="true">
        <svg width="72" height="72" viewBox="-1 -1 30 30">
          {SHAPES.map((shape, i) =>
            shape.kind === "bar" ? (
              <rect
                key={i}
                x="11"
                y="11"
                width="17"
                height="6"
                rx="3"
                style={{ "--i": i } as React.CSSProperties}
              />
            ) : (
              <circle
                key={i}
                cx={shape.cx}
                cy={shape.cy}
                r="3"
                style={{ "--i": i } as React.CSSProperties}
              />
            ),
          )}
        </svg>
        <span className="intro-wordmark">Metalira Ops</span>
      </div>
    </>
  );
}
