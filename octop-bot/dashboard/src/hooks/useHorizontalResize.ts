import { useCallback, useEffect, useRef, useState } from "react";
import { beginPointerDragSession } from "./usePointerDragSession";

interface UseHorizontalResizeOptions {
  min: number;
  max: number;
  defaultSize: number;
  storageKey?: string;
  /** Which side of the divider the resizable pane sits on (default `"left"`). */
  side?: "left" | "right";
}

function loadSize(key: string | undefined, fallback: number): number {
  if (!key) return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * Drag-to-resize a docked panel width (pixels).
 *
 * During drag, width is written to the pane via rAF — React state commits
 * only on pointerup so tree/Monaco panels stay smooth.
 */
export function useHorizontalResize({
  min,
  max,
  defaultSize,
  storageKey,
  side = "left",
}: UseHorizontalResizeOptions) {
  const [size, setSize] = useState(() => loadSize(storageKey, defaultSize));
  const [isResizing, setIsResizing] = useState(false);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const targetRef = useRef<HTMLElement | null>(null);
  const pendingRef = useRef<number | null>(null);
  const startRef = useRef({ x: 0, w: 0 });

  const onResizeStart = useCallback(
    (e: React.PointerEvent | React.MouseEvent) => {
      if ("button" in e && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const handle = e.currentTarget as HTMLElement;

      // Prefer adjacent sibling on `side`; fall back to parent of divider.
      const prev = handle.previousElementSibling;
      const nextEl = handle.nextElementSibling;
      const parent = handle.parentElement;
      const siblingCandidate =
        side === "right"
          ? nextEl instanceof HTMLElement
            ? nextEl
            : parent?.nextElementSibling instanceof HTMLElement
            ? parent.nextElementSibling
            : null
          : prev instanceof HTMLElement
          ? prev
          : parent?.previousElementSibling instanceof HTMLElement
          ? parent.previousElementSibling
          : null;
      // Split divider wrapper: tree is previous/next sibling of data-split-divider.
      const divider =
        handle.closest("[data-split-divider]") ?? handle.parentElement;
      const dividerSibling =
        side === "right"
          ? divider?.nextElementSibling
          : divider?.previousElementSibling;
      const fromDivider =
        dividerSibling instanceof HTMLElement ? dividerSibling : null;
      targetRef.current = fromDivider ?? siblingCandidate;

      startRef.current = { x: e.clientX, w: sizeRef.current };
      pendingRef.current = sizeRef.current;
      setIsResizing(true);
      if (targetRef.current) {
        targetRef.current.style.width = `${sizeRef.current}px`;
      }

      // MouseEvent path (no pointerId) — keep a minimal document listener.
      if (!("pointerId" in e)) {
        const onMove = (ev: MouseEvent) => {
          const delta =
            side === "right"
              ? startRef.current.x - ev.clientX
              : ev.clientX - startRef.current.x;
          const next = clamp(startRef.current.w + delta, min, max);
          pendingRef.current = next;
          if (targetRef.current) {
            targetRef.current.style.width = `${next}px`;
          }
        };
        const onUp = () => {
          const finalSize = pendingRef.current ?? sizeRef.current;
          pendingRef.current = null;
          targetRef.current = null;
          setIsResizing(false);
          sizeRef.current = finalSize;
          setSize(finalSize);
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          document.body.style.cursor = "";
          document.body.style.userSelect = "";
          if (storageKey) {
            try {
              localStorage.setItem(storageKey, String(finalSize));
            } catch {
              /* ignore */
            }
          }
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
        return;
      }

      beginPointerDragSession({
        pointerId: e.pointerId,
        target: handle,
        cursor: "col-resize",
        onMove: (clientX) => {
          const delta =
            side === "right"
              ? startRef.current.x - clientX
              : clientX - startRef.current.x;
          const next = clamp(startRef.current.w + delta, min, max);
          pendingRef.current = next;
          if (targetRef.current) {
            targetRef.current.style.width = `${next}px`;
          }
        },
        onEnd: () => {
          const finalSize = pendingRef.current ?? sizeRef.current;
          pendingRef.current = null;
          targetRef.current = null;
          setIsResizing(false);
          sizeRef.current = finalSize;
          setSize(finalSize);
          if (storageKey) {
            try {
              localStorage.setItem(storageKey, String(finalSize));
            } catch {
              /* ignore */
            }
          }
        },
      });
    },
    [min, max, side, storageKey],
  );

  useEffect(() => {
    const clamped = clamp(size, min, max);
    if (clamped !== size) setSize(clamped);
  }, [min, max, size]);

  return { size, isResizing, onResizeStart };
}
