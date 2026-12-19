import { memo, useEffect, useRef } from "react";
import styles from "./ComposerTypingEffect.module.less";

// The bundled Electron supports value ranges. Older WebViews keep a small
// edge pulse instead of mirroring the text or guessing where lines wrap.
type TextAreaWithRange = HTMLTextAreaElement & {
  createValueRange?: (
    start: number,
    end: number,
  ) => {
    getBoundingClientRect: () => DOMRect;
    disconnect: () => void;
  };
};

export const ComposerTypingEffect = memo(function ComposerTypingEffect() {
  const layer = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const surface = layer.current;
    const input =
      surface?.parentElement?.querySelector<TextAreaWithRange>("textarea");
    if (!surface || !input) return;
    const [trail, dust] = surface.children;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce), (forced-colors: active)",
    );
    let frame = 0;
    let previous: { x: number; y: number } | undefined;
    let glide: Animation | undefined;
    let flecks: Animation | undefined;

    const reset = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      previous = undefined;
      glide?.cancel();
      flecks?.cancel();
    };

    const draw = () => {
      frame = 0;
      const offset = input.selectionStart;
      if (input !== document.activeElement || offset !== input.selectionEnd)
        return;
      const range = input.createValueRange?.(offset, offset);
      if (!range) {
        glide?.cancel();
        glide = trail.animate(
          [
            {
              transform: "translate(24px, 1px) rotate(-90deg) scaleY(1)",
              opacity: 0.65,
            },
            {
              transform: "translate(36px, 1px) rotate(-90deg) scaleY(4)",
              opacity: 0,
            },
          ],
          260,
        );
        return;
      }

      const caret = range.getBoundingClientRect();
      range.disconnect();
      if (!caret.height) return;
      const box = surface.getBoundingClientRect();
      const x = Math.round(caret.left - box.left);
      const y = Math.round(caret.top - box.top);
      // Keep the real caret visible. Only follow nearby keystrokes on the same line.
      const from =
        previous && previous.y === y && Math.abs(previous.x - x) <= 32
          ? previous.x
          : x - 5;
      previous = { x, y };
      const at = (left: number) =>
        `translate(${left}px, ${y}px) scaleY(${caret.height / 16})`;
      glide?.cancel();
      glide = trail.animate(
        [
          { transform: at(from), opacity: 0.3, easing: "ease-out" },
          { transform: at(x), opacity: 0.95, offset: 0.28 },
          { transform: at(x), opacity: 0 },
        ],
        320,
      );
      flecks?.cancel();
      flecks = dust.animate(
        [
          {
            transform: `translate(${x}px, ${y + 5}px) scale(0.45)`,
            opacity: 0.9,
          },
          {
            transform: `translate(${x + 5}px, ${y - 7}px) scale(1.25)`,
            opacity: 0,
          },
        ],
        { duration: 360, easing: "ease-out" },
      );
    };

    const schedule = () => {
      if (!frame && !reduced.matches && typeof trail.animate === "function")
        frame = requestAnimationFrame(draw);
    };
    const onInput = (event: Event) => {
      const { isComposing, inputType } = event as InputEvent;
      if (!isComposing && inputType === "insertText") schedule();
      else reset();
    };
    const onCommit = (event: CompositionEvent) => {
      if (event.data) schedule();
    };
    const onScroll = () => {
      // Autoscroll can precede the pending frame for a newly wrapped line.
      if (!frame) reset();
    };
    input.addEventListener("input", onInput);
    input.addEventListener("compositionend", onCommit);
    input.addEventListener("blur", reset);
    input.addEventListener("scroll", onScroll);
    return () => {
      reset();
      input.removeEventListener("input", onInput);
      input.removeEventListener("compositionend", onCommit);
      input.removeEventListener("blur", reset);
      input.removeEventListener("scroll", onScroll);
    };
  }, []);

  return (
    <span className={styles.layer} ref={layer} aria-hidden>
      <span className={styles.trail} />
      <span className={styles.dust} />
    </span>
  );
});
