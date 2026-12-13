import { useDesktopChromeStyle } from "../hooks/useDesktopChrome";
import { useWindowFullscreen } from "../hooks/useWindowFullscreen";
import {
  chromeTopBandPx,
  DESKTOP_DRAG_REGION_CLASS,
  windowControlsInset,
} from "../utils/desktopChrome";

/**
 * Transparent top-edge window drag hit target beside the window buttons
 * (macOS traffic lights on the left, Windows/Linux caption buttons on the right).
 * Columns paint their own surfaces seamlessly up to y=0 underneath this band
 * and push interactive headers down by `--octop-caption-top`, keeping the full
 * top strip draggable without an opaque bar cutting across columns.
 */
export default function DesktopWindowDragBand({
  position = "fixed",
}: {
  position?: "fixed" | "absolute";
}) {
  const desktopChrome = useDesktopChromeStyle();
  const windowFullscreen = useWindowFullscreen();
  if (!desktopChrome || windowFullscreen) return null;

  return (
    <div
      aria-hidden
      className={`${DESKTOP_DRAG_REGION_CLASS} octop-shell-drag-band`}
      style={{
        position,
        top: 0,
        left: windowControlsInset(desktopChrome, "start"),
        right: windowControlsInset(desktopChrome, "end"),
        height: chromeTopBandPx(desktopChrome),
        pointerEvents: "none",
      }}
    />
  );
}
