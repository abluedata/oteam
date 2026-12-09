import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import styles from "../AiTeamWorkspace.module.less";
import { RIGHT_PANEL_STORAGE_KEYS } from "../aiTeamUtils";
import type { ToastFn } from "../TeamAndRoleModals";
import type { TaskSubView, WorkspaceNavView } from "./workspaceSelectors";

interface UseWorkspaceSplitLayoutParams {
  activeNav: WorkspaceNavView;
  taskSubView: TaskSubView;
  mobile: boolean;
  toast: ToastFn;
}

export function useWorkspaceSplitLayout({
  activeNav,
  taskSubView,
  mobile,
  toast,
}: UseWorkspaceSplitLayoutParams) {
  const rootRef = useRef<HTMLDivElement>(null);
  const appWindowRef = useRef<HTMLDivElement>(null);

  const [rightCollapsed, setRightCollapsed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(RIGHT_PANEL_STORAGE_KEYS.collapsed);
      if (saved !== null) return saved === "1";
    } catch {
      // ignore
    }
    return typeof window !== "undefined" && window.innerWidth <= 920;
  });

  const [rightWidth, setRightWidth] = useState<number | null>(() => {
    try {
      const saved = localStorage.getItem(RIGHT_PANEL_STORAGE_KEYS.width);
      const parsed = saved ? Number(saved) : NaN;
      return Number.isFinite(parsed) && parsed >= 340 ? parsed : null;
    } catch {
      return null;
    }
  });
  const pendingRightWidthRef = useRef<number | null>(null);
  const rightWidthRef = useRef<number | null>(rightWidth);
  rightWidthRef.current = rightWidth;

  const [resizing, setResizing] = useState(false);
  const [narrowViewport, setNarrowViewport] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= 920,
  );

  const toggleRightCollapsed = useCallback((next?: boolean) => {
    setRightCollapsed((prev) => {
      const val = typeof next === "boolean" ? next : !prev;
      try {
        localStorage.setItem(
          RIGHT_PANEL_STORAGE_KEYS.collapsed,
          val ? "1" : "0",
        );
      } catch {
        // ignore
      }
      return val;
    });
  }, []);

  const resetRightWidth = useCallback(() => {
    setRightWidth(null);
    try {
      localStorage.removeItem(RIGHT_PANEL_STORAGE_KEYS.width);
    } catch {
      // ignore
    }
    toast("已恢复默认宽度", "info");
  }, [toast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeNav !== "tasks") return;
      if (
        (e.altKey && e.key === "]") ||
        ((e.ctrlKey || e.metaKey) && e.key === "\\")
      ) {
        e.preventDefault();
        toggleRightCollapsed();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeNav, toggleRightCollapsed]);

  useEffect(() => {
    if (!resizing) return;
    let rafId: number | null = null;
    const cachedRect = appWindowRef.current?.getBoundingClientRect() ?? null;
    pendingRightWidthRef.current = rightWidthRef.current;
    const onMove = (e: PointerEvent) => {
      const rect = cachedRect ?? appWindowRef.current?.getBoundingClientRect();
      if (!rect || window.innerWidth <= 920) return;
      const clientX = e.clientX;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        const maxW = Math.floor(rect.width * 0.62);
        const next = Math.max(
          340,
          Math.min(maxW, Math.round(rect.right - clientX)),
        );
        pendingRightWidthRef.current = next;
        if (rootRef.current) {
          rootRef.current.style.setProperty("--right-w", `${next}px`);
        } else {
          setRightWidth(next);
        }
      });
    };
    const onUp = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      const committed = pendingRightWidthRef.current;
      pendingRightWidthRef.current = null;
      setResizing(false);
      setRightWidth((cur) => {
        const finalWidth = committed ?? cur;
        if (finalWidth) {
          try {
            localStorage.setItem(
              RIGHT_PANEL_STORAGE_KEYS.width,
              String(finalWidth),
            );
          } catch {
            // ignore
          }
        }
        return finalWidth;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [resizing]);

  useEffect(() => {
    const onResize = () => {
      setNarrowViewport(window.innerWidth <= 920);
      const rect = appWindowRef.current?.getBoundingClientRect();
      if (!rect) return;
      if (window.innerWidth <= 920) {
        setRightCollapsed(true);
        return;
      }
      setRightWidth((cur) => {
        if (!cur) return null;
        const maxW = Math.floor(rect.width * 0.62);
        return Math.max(340, Math.min(maxW, cur));
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const isWide = activeNav !== "tasks" || taskSubView === "board";
  const windowClass = [
    styles.appWindow,
    mobile
      ? styles.mobileMode
      : isWide
      ? styles.wideMode
      : rightCollapsed
      ? styles.rightCollapsed
      : "",
    !resizing ? styles.rightPanelSmooth : "",
  ]
    .filter(Boolean)
    .join(" ");

  const rootStyle: CSSProperties | undefined =
    !mobile && !isWide && !rightCollapsed && rightWidth
      ? ({ ["--right-w" as string]: `${rightWidth}px` } as CSSProperties)
      : undefined;

  return {
    rootRef,
    appWindowRef,
    rightCollapsed,
    toggleRightCollapsed,
    rightWidth,
    resetRightWidth,
    resizing,
    setResizing,
    narrowViewport,
    windowClass,
    rootStyle,
  };
}

export type WorkspaceSplitLayoutController = ReturnType<
  typeof useWorkspaceSplitLayout
>;
