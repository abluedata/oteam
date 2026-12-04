import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronRight } from "lucide-react";

const THUMB_SIZE = 40;
const COMPLETE_RATIO = 0.92;
const COMPLETE_PERCENT = Math.round(COMPLETE_RATIO * 100);
const KEY_STEP_PERCENT = 20;
const KEY_LARGE_STEP_PERCENT = 50;

export type SlideCaptchaProps = {
  hint: string;
  verifiedLabel: string;
  onVerified: () => void;
  /** Bump to force the control back to the unverified state. */
  resetKey?: number;
};

function trackMaxOffset(track: HTMLElement | null): number {
  if (!track) return 0;
  return Math.max(0, track.getBoundingClientRect().width - THUMB_SIZE);
}

function clientXFromEvent(e: MouseEvent | TouchEvent): number {
  if ("touches" in e) {
    const t = e.changedTouches[0] ?? e.touches[0];
    return t?.clientX ?? 0;
  }
  return e.clientX;
}

export default function SlideCaptcha({
  hint,
  verifiedLabel,
  onVerified,
  resetKey = 0,
}: SlideCaptchaProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const verifiedRef = useRef(false);
  const startXRef = useRef(0);
  const startOffsetRef = useRef(0);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [offset, setOffset] = useState(0);
  const [maxOffset, setMaxOffset] = useState(0);
  const [progress, setProgress] = useState(0);
  const [verified, setVerified] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [focused, setFocused] = useState(false);

  verifiedRef.current = verified;

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const measure = useCallback(() => {
    setMaxOffset(trackMaxOffset(trackRef.current));
  }, []);

  useEffect(() => {
    measure();
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(track);
    return () => ro.disconnect();
  }, [measure]);

  useEffect(() => {
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    setOffset(0);
    setProgress(0);
    setVerified(false);
    setDragging(false);
  }, [resetKey]);

  const complete = useCallback(
    (max: number) => {
      if (verifiedRef.current) return;
      verifiedRef.current = true;
      setOffset(max);
      setProgress(100);
      setVerified(true);
      onVerified();
    },
    [onVerified],
  );

  const clampOffset = (raw: number, max: number) =>
    Math.min(max, Math.max(0, raw));

  const applyKeyboardProgress = useCallback(
    (nextRawPercent: number) => {
      if (verifiedRef.current) return;
      const clamped = Math.min(100, Math.max(0, Math.round(nextRawPercent)));
      const max = trackMaxOffset(trackRef.current);
      setMaxOffset(max);
      if (clamped >= COMPLETE_PERCENT) {
        complete(max);
        return;
      }
      setProgress(clamped);
      setOffset(max > 0 ? Math.round((clamped / 100) * max) : 0);
    },
    [complete],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (verifiedRef.current) return;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      applyKeyboardProgress(progress + (e.shiftKey ? 25 : KEY_STEP_PERCENT));
    } else if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      applyKeyboardProgress(progress - (e.shiftKey ? 25 : KEY_STEP_PERCENT));
    } else if (e.key === "PageUp") {
      e.preventDefault();
      applyKeyboardProgress(progress + KEY_LARGE_STEP_PERCENT);
    } else if (e.key === "PageDown") {
      e.preventDefault();
      applyKeyboardProgress(progress - KEY_LARGE_STEP_PERCENT);
    } else if (e.key === "Home") {
      e.preventDefault();
      applyKeyboardProgress(0);
    } else if (e.key === "End") {
      e.preventDefault();
      applyKeyboardProgress(100);
    }
  };

  const beginDrag = (clientX: number) => {
    if (verifiedRef.current) return;
    dragCleanupRef.current?.();
    const max = trackMaxOffset(trackRef.current);
    setMaxOffset(max);
    startXRef.current = clientX;
    startOffsetRef.current = offset;
    setDragging(true);

    const onMove = (ev: MouseEvent | TouchEvent) => {
      if (verifiedRef.current) return;
      if ("cancelable" in ev && ev.cancelable) ev.preventDefault();
      const moveMax = trackMaxOffset(trackRef.current);
      const nextOffset = clampOffset(
        startOffsetRef.current + (clientXFromEvent(ev) - startXRef.current),
        moveMax,
      );
      setOffset(nextOffset);
      setProgress(moveMax > 0 ? Math.round((nextOffset / moveMax) * 100) : 0);
    };

    const onUp = (ev: MouseEvent | TouchEvent) => {
      cleanup();
      if (verifiedRef.current) return;
      const upMax = trackMaxOffset(trackRef.current);
      const next = clampOffset(
        startOffsetRef.current + (clientXFromEvent(ev) - startXRef.current),
        upMax,
      );
      if (upMax > 0 && next / upMax >= COMPLETE_RATIO) {
        complete(upMax);
      } else {
        setOffset(0);
        setProgress(0);
      }
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onUp);
      window.removeEventListener("touchcancel", onUp);
      dragCleanupRef.current = null;
      setDragging(false);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onUp);
    window.addEventListener("touchcancel", onUp);
  };

  const measuredMax = maxOffset || trackMaxOffset(trackRef.current);
  const currentPercent = verified
    ? 100
    : dragging && measuredMax > 0
    ? Math.round((offset / measuredMax) * 100)
    : progress;
  const thumbLeft = verified
    ? measuredMax
    : measuredMax > 0
    ? dragging
      ? offset
      : Math.round((progress / 100) * measuredMax)
    : offset;
  const fillWidth =
    measuredMax > 0
      ? thumbLeft + THUMB_SIZE / 2
      : currentPercent > 0
      ? `${currentPercent}%`
      : THUMB_SIZE / 2;

  return (
    <div style={{ position: "relative", width: "100%" }}>
      <div
        ref={trackRef}
        data-testid="slide-captcha-track"
        role="slider"
        tabIndex={0}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={currentPercent}
        aria-valuetext={
          verified
            ? verifiedLabel
            : currentPercent > 0
            ? `${currentPercent}% · ${hint}`
            : hint
        }
        aria-label={hint}
        onKeyDown={handleKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={{
          position: "relative",
          width: "100%",
          height: THUMB_SIZE,
          borderRadius: 10,
          background: verified
            ? "var(--fn-success-bg, #e8f8ef)"
            : "var(--fn-bg-layout)",
          border: `1px solid ${
            verified
              ? "var(--fn-success-border, #86d3a9)"
              : focused
              ? "var(--fn-color-brand, #4f46e5)"
              : "var(--fn-border-primary)"
          }`,
          boxShadow: focused
            ? "0 0 0 3px var(--fn-color-brand-glow, rgba(79, 70, 229, 0.2))"
            : undefined,
          outline: "none",
          overflow: "hidden",
          userSelect: "none",
          touchAction: "none",
          transition: "border-color 0.15s ease, box-shadow 0.15s ease",
        }}
      >
        <div
          aria-hidden
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            paddingLeft: verified ? 8 : THUMB_SIZE + 6,
            paddingRight: verified ? THUMB_SIZE + 6 : 10,
            fontSize: 12.5,
            color: verified
              ? "var(--fn-success, #16a34a)"
              : "var(--fn-text-tertiary)",
            pointerEvents: "none",
          }}
        >
          <span
            style={{
              display: "block",
              maxWidth: "100%",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {verified ? verifiedLabel : hint}
          </span>
        </div>

        {!verified && (
          <div
            aria-hidden
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              bottom: 0,
              width: fillWidth,
              background: "var(--fn-color-brand-bg, rgba(79, 70, 229, 0.12))",
              pointerEvents: "none",
            }}
          />
        )}

        <div
          data-testid="slide-captcha-thumb"
          onMouseDown={(e) => {
            e.preventDefault();
            trackRef.current?.focus();
            beginDrag(e.clientX);
          }}
          onTouchStart={(e) => {
            const t = e.touches[0];
            if (!t) return;
            beginDrag(t.clientX);
          }}
          style={{
            position: "absolute",
            left: thumbLeft,
            top: 0,
            width: THUMB_SIZE,
            height: THUMB_SIZE,
            borderRadius: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: verified
              ? "var(--fn-success, #16a34a)"
              : "var(--fn-bg-elevated)",
            border: `1px solid ${
              verified
                ? "transparent"
                : focused
                ? "var(--fn-color-brand, #4f46e5)"
                : "var(--fn-border-primary)"
            }`,
            boxShadow: focused
              ? "0 0 0 2px var(--fn-color-brand-glow, rgba(79, 70, 229, 0.2))"
              : "0 1px 4px rgba(0,0,0,0.12)",
            cursor: verified ? "default" : dragging ? "grabbing" : "grab",
            color: verified
              ? "#fff"
              : focused
              ? "var(--fn-color-brand, #4f46e5)"
              : "var(--fn-text-secondary)",
          }}
        >
          {verified ? (
            <Check size={18} strokeWidth={2.5} />
          ) : (
            <ChevronRight size={18} />
          )}
        </div>
      </div>

      <span
        role="status"
        aria-live="polite"
        style={{
          position: "absolute",
          width: 1,
          height: 1,
          padding: 0,
          margin: -1,
          overflow: "hidden",
          clip: "rect(0, 0, 0, 0)",
          whiteSpace: "nowrap",
          border: 0,
        }}
      >
        {verified ? verifiedLabel : ""}
      </span>
    </div>
  );
}
