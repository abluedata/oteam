import { useEffect, useState } from "react";

export function useRightPanelMaximize(
  activeGroupId: string | null | undefined,
  rightCollapsed: boolean,
) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    setMaximized(false);
  }, [activeGroupId]);

  useEffect(() => {
    if (rightCollapsed && maximized) {
      setMaximized(false);
    }
  }, [rightCollapsed, maximized]);

  useEffect(() => {
    if (!maximized) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) {
        return;
      }
      e.preventDefault();
      setMaximized(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [maximized]);

  return [maximized, setMaximized] as const;
}
