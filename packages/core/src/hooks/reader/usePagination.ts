/**
 * usePagination — handles page flip and scroll navigation via
 * mouse events from the host container and iframe bridge.
 *
 * Strategy: Leading-edge throttle with "idle unlock".
 */
import { useCallback, useEffect, useRef } from "react";
import type { FoliateView } from "./useFoliateView";

interface UsePaginationOptions {
  bookKey: string;
  viewRef: React.RefObject<FoliateView | null>;
  containerRef: React.RefObject<HTMLDivElement | null>;
  isFixedLayout?: boolean;
}

/** Minimum cooldown after a page turn (ms) */
const WHEEL_MIN_COOLDOWN_MS = 350;

/** After the last wheel event, wait this long before unlocking (ms). */
const WHEEL_IDLE_MS = 200;

/** Accumulate trackpad deltas at the edge without waiting for a pause. */
const EDGE_TURN_PIXELS = 48;

function normalizeWheelPixels(delta: number, deltaMode = 0) {
  if (deltaMode === 1) return delta * 16;
  if (deltaMode === 2) return delta * 300;
  return delta;
}

function getScrollableDistance(element: HTMLElement, axis: "x" | "y") {
  return axis === "x"
    ? Math.max(0, element.scrollWidth - element.clientWidth)
    : Math.max(0, element.scrollHeight - element.clientHeight);
}

type FixedWheelOutcome = "scrolled" | "edge" | "none";

function scrollFixedLayoutPage(view: FoliateView, deltaY: number, deltaX = 0): FixedWheelOutcome {
  const renderer = view.renderer as HTMLElement | undefined;
  if (!renderer) return "none";

  const maxY = getScrollableDistance(renderer, "y");
  const maxX = getScrollableDistance(renderer, "x");
  if (maxY <= 1 && maxX <= 1) return "none";

  const beforeTop = renderer.scrollTop;
  const beforeLeft = renderer.scrollLeft;
  const top = maxY > 1 ? deltaY : 0;
  const left = maxX > 1 ? deltaX : 0;
  if (Math.abs(deltaY) >= Math.abs(deltaX) && top &&
      (top > 0 ? beforeTop < maxY - 1 : beforeTop > 1)) {
    renderer.scrollBy({ top, left, behavior: "instant" });
    return "scrolled";
  }
  if (Math.abs(top) < 1 && Math.abs(left) < 1) return "edge";

  renderer.scrollBy({ top, left, behavior: "instant" });
  const moved = Math.abs(deltaY) >= Math.abs(deltaX)
    ? Math.abs(renderer.scrollTop - beforeTop) > 0.5
    : Math.abs(renderer.scrollLeft - beforeLeft) > 0.5;
  return moved ? "scrolled" : "edge";
}

export function usePagination({
  bookKey,
  viewRef,
  containerRef,
  isFixedLayout = false,
}: UsePaginationOptions) {
  const wheelLocked = useRef(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockTime = useRef(0);
  const edgeWheel = useRef<{ renderer?: HTMLElement; delta: number; lastAt: number }>({ delta: 0, lastAt: 0 });

  const handleWheel = useCallback(
    (deltaY: number, deltaX = 0, deltaMode = 0) => {
      const view = viewRef.current;
      if (!view) return;

      const renderer = view.renderer as (HTMLElement & { scrolled?: boolean }) | undefined;
      if (renderer?.scrolled) return;

      const pxY = normalizeWheelPixels(deltaY, deltaMode);
      const pxX = normalizeWheelPixels(deltaX, deltaMode);
      const delta = Math.abs(pxY) >= Math.abs(pxX) ? pxY : pxX;

      if (isFixedLayout) {
        const outcome = scrollFixedLayoutPage(view, pxY, pxX);
        const edge = edgeWheel.current;
        if (outcome === "scrolled") {
          edge.delta = 0;
          wheelLocked.current = false;
          if (idleTimer.current) clearTimeout(idleTimer.current);
          return;
        }
        const now = Date.now();
        if (now - lockTime.current < WHEEL_MIN_COOLDOWN_MS) return;
        if (outcome === "edge" && !wheelLocked.current) {
          if (edge.renderer !== renderer || now - edge.lastAt > WHEEL_IDLE_MS ||
              Math.sign(edge.delta) !== Math.sign(delta)) edge.delta = 0;
          edge.renderer = renderer;
          edge.lastAt = now;
          edge.delta += delta;
          if (Math.abs(edge.delta) < EDGE_TURN_PIXELS) return;
          edge.delta = 0;
        }
      }

      if (Math.abs(delta) < 2) return;

      if (wheelLocked.current) {
        if (idleTimer.current) clearTimeout(idleTimer.current);
        idleTimer.current = setTimeout(() => {
          const elapsed = Date.now() - lockTime.current;
          if (elapsed >= WHEEL_MIN_COOLDOWN_MS) {
            wheelLocked.current = false;
          } else {
            idleTimer.current = setTimeout(() => {
              wheelLocked.current = false;
            }, WHEEL_MIN_COOLDOWN_MS - elapsed);
          }
        }, WHEEL_IDLE_MS);
        return;
      }

      if (delta > 0) {
        view.next();
      } else {
        view.prev();
      }

      wheelLocked.current = true;
      lockTime.current = Date.now();
      idleTimer.current = setTimeout(() => {
        wheelLocked.current = false;
      }, WHEEL_IDLE_MS);
    },
    [isFixedLayout, viewRef],
  );

  useEffect(() => {
    return () => {
      if (idleTimer.current) clearTimeout(idleTimer.current);
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data?.type || data.bookKey !== bookKey) return;

      switch (data.type) {
        case "iframe-wheel":
          if (data.ctrlKey || data.metaKey) return;
          if (viewRef.current?.renderer?.scrolled) return;
          handleWheel(data.deltaY, data.deltaX || 0, data.deltaMode || 0);
          break;
      }
    };

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [bookKey, handleWheel, viewRef]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.defaultPrevented) return;
      if ((e.target as Element)?.closest?.("[data-story-panel], [role=dialog], [role=menu]")) return;
      if (viewRef.current?.renderer?.scrolled) return;
      e.preventDefault();
      handleWheel(e.deltaY, e.deltaX, e.deltaMode);
    };

    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [containerRef, handleWheel, viewRef]);

  return { handleWheel };
}
