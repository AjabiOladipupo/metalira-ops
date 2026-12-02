"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";

import { LiraAvatar } from "@/components/lira-avatar";
import { SheetTrigger } from "@/components/ui/sheet";
import {
  LIRA_DEFAULT_POSITION,
  LIRA_DRAG_THRESHOLD,
  clampPoint,
  clearLiraPosition,
  isLiraMoveKey,
  liraBounds,
  liraMoveAnnouncement,
  loadLiraPosition,
  moveByKey,
  positionToPoint,
  saveLiraPosition,
  snapToEdge,
  type Bounds,
  type Insets,
  type LiraPosition,
  type Point,
} from "@/lib/lira-position";
import { cn } from "@/lib/utils";

/**
 * Where Lira's button is, saved per viewer (slice L1.4). `null` until the page has mounted: the
 * server can't know the screen or the saved place, so the first paint uses the default corner.
 * `announcement` feeds a polite live region, so a screen reader hears each move.
 */
export function useLiraPosition() {
  const [position, setPosition] = useState<LiraPosition | null>(null);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    // Storage is read only after mount (it doesn't exist on the server).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPosition(loadLiraPosition());
  }, []);

  // The same words twice in a row are not re-read by every screen reader, so alternate a
  // trailing no-break space.
  const announce = useCallback((message: string) => {
    setAnnouncement((current) => (current === message ? `${message} ` : message));
  }, []);

  const place = useCallback(
    (next: LiraPosition, message: string) => {
      setPosition(next);
      saveLiraPosition(next);
      announce(message);
    },
    [announce],
  );

  const reset = useCallback(() => {
    clearLiraPosition();
    setPosition(LIRA_DEFAULT_POSITION);
    announce("Lira moved back to the corner");
  }, [announce]);

  return { position, announcement, place, reset };
}

function readInsets(): Insets {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
  document.body.appendChild(probe);
  const style = getComputedStyle(probe);
  const insets = {
    top: parseFloat(style.paddingTop) || 0,
    right: parseFloat(style.paddingRight) || 0,
    bottom: parseFloat(style.paddingBottom) || 0,
    left: parseFloat(style.paddingLeft) || 0,
  };
  probe.remove();
  return insets;
}

interface Layout {
  bounds: Bounds;
  size: number;
}

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
  moved: boolean;
}

/**
 * Lira's floating avatar button (slices L1.3, L1.4). It opens the panel on a tap, click, Enter or
 * Space. Dragged past 6px with a mouse, finger or pen it follows the pointer instead, and on
 * release snaps to the nearer left or right edge (a short spring; instant with reduced motion).
 * With the button focused, Alt+Left and Alt+Right switch edges and Alt+Up and Alt+Down step it.
 * Only the button takes `touch-action: none`, so the page still scrolls everywhere else.
 */
export function LiraFab({
  position,
  onPlace,
}: {
  position: LiraPosition | null;
  onPlace: (next: LiraPosition, message: string) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const drag = useRef<Drag | null>(null);
  const lastPoint = useRef<Point | null>(null);
  const suppressClick = useRef(false);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [dragPoint, setDragPoint] = useState<Point | null>(null);
  // Animate only moves the person makes, not the first placement or a resize.
  const [snap, setSnap] = useState(false);

  useEffect(() => {
    function measure() {
      const size = buttonRef.current?.offsetWidth || 48;
      const viewport = {
        width: document.documentElement.clientWidth,
        height: window.innerHeight,
        insets: readInsets(),
      };
      setSnap(false);
      setLayout({ bounds: liraBounds(viewport, size), size });
    }
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const placed = position && layout ? positionToPoint(position, layout.bounds) : null;
  const point = dragPoint ?? placed;
  const dragging = dragPoint !== null;
  const edge = position?.edge ?? "left";

  function finish(event: PointerEvent<HTMLButtonElement>, cancelled: boolean) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!current.moved || !layout || !position) return;
    suppressClick.current = !cancelled;
    const end =
      cancelled || !Number.isFinite(event.clientX)
        ? (lastPoint.current ?? placed)
        : {
            x: current.originX + event.clientX - current.startX,
            y: current.originY + event.clientY - current.startY,
          };
    const next = end ? snapToEdge(end, layout.bounds, layout.size) : position;
    setDragPoint(null);
    lastPoint.current = null;
    setSnap(true);
    onPlace(
      next,
      next.edge !== position.edge
        ? `Lira moved to the ${next.edge} edge`
        : `Lira moved, on the ${next.edge} edge`,
    );
  }

  return (
    <div
      className={cn(
        "lira-fab fixed z-40",
        point
          ? "top-0 left-0"
          : // Before mount: the default corner in CSS (beside the 240px sidebar on wide screens).
            "bottom-[calc(1rem+env(safe-area-inset-bottom))] left-[calc(1rem+env(safe-area-inset-left))] lg:left-[calc(15rem+1rem+env(safe-area-inset-left))]",
      )}
      style={point ? { transform: `translate3d(${point.x}px, ${point.y}px, 0)` } : undefined}
      data-testid="lira-fab"
      data-edge={edge}
      data-snap={snap && !dragging ? "" : undefined}
    >
      <SheetTrigger asChild>
        <button
          ref={buttonRef}
          type="button"
          aria-label="Ask Lira"
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown"
          data-dragging={dragging ? "true" : undefined}
          onPointerDown={(event) => {
            suppressClick.current = false;
            if (
              !placed ||
              !event.isPrimary ||
              (event.pointerType === "mouse" && event.button !== 0)
            )
              return;
            drag.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startY: event.clientY,
              originX: placed.x,
              originY: placed.y,
              moved: false,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const current = drag.current;
            if (!current || current.pointerId !== event.pointerId || !layout) return;
            const dx = event.clientX - current.startX;
            const dy = event.clientY - current.startY;
            if (!current.moved && Math.hypot(dx, dy) < LIRA_DRAG_THRESHOLD) return;
            current.moved = true;
            const next = clampPoint(
              { x: current.originX + dx, y: current.originY + dy },
              layout.bounds,
            );
            lastPoint.current = next;
            setDragPoint(next);
          }}
          onPointerUp={(event) => finish(event, false)}
          onPointerCancel={(event) => finish(event, true)}
          onClick={(event) => {
            // The click that ends a drag doesn't open the panel.
            if (suppressClick.current) {
              suppressClick.current = false;
              event.preventDefault();
            }
          }}
          onKeyDown={(event) => {
            if (!event.altKey || !isLiraMoveKey(event.key) || !position || !layout) return;
            event.preventDefault();
            const next = moveByKey(position, event.key, layout.bounds);
            setSnap(true);
            onPlace(next, liraMoveAnnouncement(position, next));
          }}
          className={cn(
            "peer flex size-12 touch-none items-center justify-center overflow-hidden rounded-full border-2 border-foreground bg-background text-foreground outline-offset-2 select-none focus-visible:outline-2 focus-visible:outline-signal lg:size-14",
            dragging
              ? "cursor-grabbing outline-2 outline-signal"
              : "motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out motion-safe:hover:-translate-y-0.5 motion-safe:active:translate-y-0",
          )}
        >
          <LiraAvatar size={48} className="pointer-events-none size-full" />
        </button>
      </SheetTrigger>
      {/* The tooltip repeats the button's accessible name, so screen readers skip it. It sits on
          the open side of the button: right of it on the left edge, left of it on the right. */}
      <span
        aria-hidden
        data-testid="lira-fab-tip"
        className={cn(
          "pointer-events-none absolute top-1/2 flex -translate-y-1/2 flex-col rounded-lg bg-foreground px-2.5 py-1.5 text-[13px] font-medium whitespace-nowrap text-background opacity-0 motion-safe:transition-opacity motion-safe:duration-150",
          edge === "right" ? "right-full mr-2" : "left-full ml-2",
          dragging ? null : "peer-hover:opacity-100 peer-focus-visible:opacity-100",
        )}
      >
        <span>Ask Lira</span>
        <span className="text-xs font-normal opacity-75">Drag to move</span>
      </span>
    </div>
  );
}
