import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Minus, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import styles from "./stage.module.less";

function adjust(current: number, step: number) {
  return step === 0 ? 100 : Math.min(200, Math.max(50, current + step * 10));
}

export function useWorkspaceZoom(enabled: boolean) {
  const [zoom, setZoom] = useState(100);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const host = ref.current;
    if (!enabled || !host) return;
    let delta = 0;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      delta += event.deltaY;
      if (Math.abs(delta) >= 4) {
        const step = -Math.sign(delta);
        setZoom((old) => adjust(old, step));
        delta = 0;
      }
    };
    host.addEventListener("wheel", wheel, { capture: true, passive: false });
    return () => host.removeEventListener("wheel", wheel, true);
  }, [enabled]);
  const shortcut = (event: KeyboardEvent) => {
    if (
      !enabled ||
      !(event.metaKey || event.ctrlKey) ||
      event.altKey ||
      event.nativeEvent.isComposing
    )
      return;
    if (!["=", "+", "-", "0"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.key === "0" ? 0 : event.key === "-" ? -1 : 1;
    setZoom((old) => adjust(old, step));
  };
  return {
    zoom,
    ref,
    shortcut,
    change: (step: number) => setZoom((old) => adjust(old, step)),
  };
}

export function WorkspaceZoom({
  zoom,
  change,
}: Pick<ReturnType<typeof useWorkspaceZoom>, "zoom" | "change">) {
  const { t } = useTranslation();
  return (
    <span className={styles.zoom}>
      <button
        type="button"
        disabled={zoom <= 50}
        aria-label={t("workspace.pdfZoomOut")}
        title={t("workspace.pdfZoomOut")}
        onClick={() => change(-1)}
      >
        <Minus size={12} />
      </button>
      <button
        type="button"
        aria-label={t("workspace.pdfZoomReset")}
        title={t("workspace.pdfZoomReset")}
        onClick={() => change(0)}
      >
        <span key={zoom}>{zoom}%</span>
      </button>
      <button
        type="button"
        disabled={zoom >= 200}
        aria-label={t("workspace.pdfZoomIn")}
        title={t("workspace.pdfZoomIn")}
        onClick={() => change(1)}
      >
        <Plus size={12} />
      </button>
    </span>
  );
}
