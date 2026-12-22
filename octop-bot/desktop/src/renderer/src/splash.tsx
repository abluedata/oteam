import { createElement } from "react";
import "../../../../dashboard/public/oteam-loading/index.js";
import { LinuxWindowControls } from "./linux-window-controls";
import { mount } from "./mount";
import "./base.less";
import styles from "./splash.module.less";

/**
 * The main process swaps this window to the dashboard once /api/health
 * succeeds. Keep window controls and the version outside the animated scene.
 */
function Splash() {
  const version = new URLSearchParams(window.location.search).get("version");

  return (
    <main className={styles.splash} role="status" aria-live="polite">
      <LinuxWindowControls />
      {createElement("oteam-loading", null, "正在启动服务")}
      {version ? <p className={styles.version}>{version}</p> : null}
    </main>
  );
}

mount(<Splash />);
