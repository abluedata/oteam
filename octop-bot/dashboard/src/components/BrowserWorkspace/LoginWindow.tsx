import { useRef } from "react";
import { Button } from "antd";
import { useTranslation } from "react-i18next";
import { isDesktopShell } from "../../utils/desktopBridge";
import styles from "./EgoViewport.module.less";

type Box = { x: number; y: number; width: number; height: number };
type Rect = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
export function placement(win: Box, panel: Rect) {
  const width = Math.min(
    8192,
    Math.max(972, Math.floor(panel.right - panel.left)),
  );
  const height = Math.min(
    8192,
    Math.max(600, Math.floor(panel.bottom - panel.top)),
  );
  const right = Math.min(win.width, panel.right);
  const bottom = Math.min(win.height, panel.bottom);
  return {
    left: Math.round(win.x + Math.max(0, right - width)),
    top: Math.round(win.y + Math.max(0, bottom - height)),
    width,
    height,
  };
}

export function LoginWindow({
  busy,
  redirected,
  move,
}: {
  busy: boolean;
  redirected: boolean;
  move: (box: ReturnType<typeof placement>) => void;
}) {
  const { t } = useTranslation();
  const panel = useRef<HTMLDivElement>(null);
  function position() {
    if (!panel.current) return;
    // Browser window coordinates and screenX are logical pixels, not retina pixels.
    const zoom = window.outerWidth / Math.max(1, window.innerWidth);
    const rect = panel.current.getBoundingClientRect();
    const dy = Math.max(0, window.outerHeight - window.innerHeight * zoom);
    move(
      placement(
        {
          x: window.screenX,
          y: window.screenY,
          width: window.outerWidth,
          height: window.outerHeight,
        },
        {
          left: rect.left * zoom,
          top: dy + rect.top * zoom,
          right: rect.right * zoom,
          bottom: dy + rect.bottom * zoom,
        },
      ),
    );
  }
  return (
    <div ref={panel} className={styles.login}>
      <strong>
        {t(redirected ? "ego.loginRedirect" : "ego.loginPrivate")}
      </strong>
      <span>{t("ego.loginWarning")}</span>
      {isDesktopShell() && (
        <Button type="primary" disabled={busy} onClick={position}>
          {t("ego.dockLogin")}
        </Button>
      )}
      <small>
        {t(isDesktopShell() ? "ego.nativeLogin" : "ego.localLogin")}
      </small>
    </div>
  );
}
