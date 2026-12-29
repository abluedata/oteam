import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { menuTop, railMenuLeft } from "../utils/popupLayer";
import styles from "./WorkspaceMoreMenu.module.less";

interface Props {
  anchor: HTMLElement;
  children: ReactNode;
  label: string;
  id: string;
  onClose: () => void;
  alignBottom?: boolean;
  role?: "menu" | "dialog";
}

/** A rail popup opens directly beside its navigation rail trigger. */
export default function WorkspaceMenuSurface({
  anchor,
  children,
  label,
  id,
  onClose,
  alignBottom = false,
  role = "menu",
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current!;
    const nav = anchor.closest<HTMLElement>("[data-oteam-navigation]");
    const align = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const navRight = nav ? nav.getBoundingClientRect().right : 0;
      el.style.left = railMenuLeft(anchorRect, el.offsetWidth, navRight) + "px";
      el.style.top =
        menuTop(anchorRect, el.offsetHeight, alignBottom, 0) + "px";
    };
    align();
    const resize =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(align);
    resize?.observe(anchor);
    if (nav) resize?.observe(nav);
    resize?.observe(el);
    window.addEventListener("resize", align);
    window.addEventListener("scroll", align, true);
    el
      .querySelector<HTMLElement>("button:not(:disabled),a[href]")
      ?.focus({ preventScroll: true });
    return () => {
      resize?.disconnect();
      window.removeEventListener("resize", align);
      window.removeEventListener("scroll", align, true);
    };
  }, [anchor, alignBottom]);

  useEffect(() => {
    const dismissOutside = (event: Event) => {
      const target = event.target;
      if (
        target instanceof Node &&
        !ref.current?.contains(target) &&
        !anchor.contains(target)
      ) {
        onCloseRef.current();
      }
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={ref}
      data-oteam-nav-surface=""
      className={styles.surface}
      id={id}
      role={role}
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          anchor.focus({ preventScroll: true });
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
          return;
        const choices = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>(
            "button:not(:disabled),a[href]",
          ),
        );
        if (!choices.length) return;
        event.preventDefault();
        const index = choices.indexOf(document.activeElement as HTMLElement);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
            ? choices.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + choices.length) %
              choices.length;
        choices[next].focus();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
