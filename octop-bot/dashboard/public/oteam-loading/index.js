import { createScene, duration } from "./scene.js";

// A native element can paint before React loads. The shell also bundles this
// module locally, so a cold start never waits for the dashboard HTTP server.
const template = document.createElement("template");
template.innerHTML = `
  <style>
    :host {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      box-sizing: border-box;
      padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px)
        calc(env(safe-area-inset-bottom, 0px) + min(4vh, 36px)) env(safe-area-inset-left, 0px);
      color: #101a35;
      background: #fafbff;
      --caption: #4d5b78;
      --blue: #556ff4;
      -webkit-font-smoothing: antialiased;
      user-select: none;
    }
    :host([dark]) {
      color: #f3f7ff;
      background: #090f22;
      --caption: #b8c7e5;
      --blue: #8daaff;
    }
    canvas {
      width: min(540px, 98%, 98vh);
      aspect-ratio: 720 / 452;
      min-height: 0;
      object-fit: contain;
    }
    .wordmark {
      flex: none;
      width: clamp(97px, 23vw, 115px);
      max-width: 80%;
      margin-top: clamp(4px, 1.2vh, 12px);
    }
    p {
      flex: none;
      display: flex;
      align-items: baseline;
      max-width: 92%;
      text-align: center;
      margin: 15px 0 0;
      font-size: clamp(14px, 3.7vw, 16px);
      font-weight: 500;
      letter-spacing: .06em;
      line-height: 1.5;
      color: var(--caption);
    }
    .dots { display: inline-flex; gap: 3px; margin-left: 5px }
    i { width: 3.6px; height: 3.6px; background: var(--blue); border-radius: 50% }
    @media (max-height: 400px) {
      :host { padding-bottom: env(safe-area-inset-bottom, 0px) }
      p { margin-top: 8px; font-size: 14px }
      .wordmark { width: 86px; margin: 0 }
      canvas { width: min(92%, 96vh) }
    }
  </style>
  <canvas width="720" height="452" aria-hidden="true"></canvas>
  <!-- Oteam wordmark from dashboard/public/logo_vertical_dark.svg -->
  <svg class="wordmark" viewBox="0 80 488 118" role="img" aria-label="Oteam">
    <path fill-rule="evenodd" clip-rule="evenodd" d="M 54 84 C 83 84 104 107 104 138 C 104 169 83 192 54 192 C 25 192 4 169 4 138 C 4 107 25 84 54 84 Z M 54 104 C 36.5 104 24.5 118.5 24.5 138 C 24.5 157.5 36.5 172 54 172 C 71.5 172 83.5 157.5 83.5 138 C 83.5 118.5 71.5 104 54 104 Z" fill="currentColor"/>
    <g transform="translate(2, 0)"><path d="M 128 94 C 128 90.7 130.7 88 134 88 H 141.5 C 144.8 88 147.5 90.7 147.5 94 V 113 H 163 C 166.3 113 169 115.7 169 119 V 123.5 C 169 126.8 166.3 129.5 163 129.5 H 147.5 V 164.5 C 147.5 171.2 151.2 174.8 158.2 174.8 H 164 C 167.3 174.8 170 177.5 170 180.8 V 185.5 C 170 189.1 167.2 191.8 163.5 191.8 H 154.5 C 137.5 191.8 128 182.8 128 166 V 129.5 H 119 C 115.7 129.5 113 126.8 113 123.5 V 119 C 113 115.7 115.7 113 119 113 H 128 V 94 Z" fill="currentColor"/></g>
    <g transform="translate(5, 0)"><path fill-rule="evenodd" clip-rule="evenodd" d="M 218.5 111 C 242 111 257.5 127.5 257.5 150.5 C 257.5 154.2 255 156.8 251.2 156.8 H 198.5 C 200.2 169.2 208.8 176.2 221 176.2 C 229.8 176.2 236.2 172.8 240.6 167.8 C 242.8 165.3 246.5 165 249.2 167 L 252.8 169.8 C 255.6 172 256 175.9 253.6 178.7 C 245.8 187.8 234.5 193 220.2 193 C 195.2 193 178.5 175.8 178.5 152 C 178.5 128 195.2 111 218.5 111 Z M 199 142.8 H 238 C 236.6 132.2 229.2 126.2 218.5 126.2 C 207.8 126.2 200.8 132.4 199 142.8 Z" fill="currentColor"/></g>
    <g transform="translate(7, 0)"><path fill-rule="evenodd" clip-rule="evenodd" d="M 306.5 111 C 329.5 111 344 123.2 344 143.5 V 185.5 C 344 189 341.3 191.8 337.8 191.8 H 331.2 C 327.8 191.8 325.2 189.2 325.2 185.8 V 181.2 C 319.8 188.6 310.6 193 299.2 193 C 281.5 193 269 182.2 269 168 C 269 152.6 282.2 143.8 304.2 143.8 H 324.5 V 141.5 C 324.5 131.8 317.6 126.2 306 126.2 C 296.8 126.2 290.2 129.6 286.2 134.6 C 284.1 137.3 280.3 137.8 277.5 135.8 L 273.8 133.2 C 270.9 131.1 270.4 127.1 272.7 124.2 C 280.2 115.4 292 111 306.5 111 Z M 302.5 178.2 C 315.2 178.2 324.5 170.2 324.5 159.2 V 156.5 H 305.8 C 293.8 156.5 288 160.8 288 167.5 C 288 174.2 293.8 178.2 302.5 178.2 Z" fill="currentColor"/></g>
    <g transform="translate(3, 0)"><path d="M 362 118.5 C 362 115 364.8 112.2 368.2 112.2 H 374.8 C 378.2 112.2 380.8 114.8 380.8 118.2 V 122.8 C 385.8 115.4 393.8 111 403.8 111 C 414.5 111 422.8 115.8 427.2 124.2 C 433.2 115.6 442.2 111 453.2 111 C 469.5 111 480 122.2 480 140.5 V 185.5 C 480 189 477.2 191.8 473.8 191.8 H 466.8 C 463.3 191.8 460.5 189 460.5 185.5 V 143.5 C 460.5 133 455 127.2 446.2 127.2 C 437.2 127.2 431 133.6 431 144.5 V 185.5 C 431 189 428.2 191.8 424.8 191.8 H 417.8 C 414.3 191.8 411.5 189 411.5 185.5 V 143.5 C 411.5 133 406 127.2 397.2 127.2 C 388.2 127.2 381.5 133.6 381.5 144.5 V 185.5 C 381.5 189 378.7 191.8 375.2 191.8 H 368.2 C 364.8 191.8 362 189 362 185.5 V 118.5 Z" fill="currentColor"/></g>
  </svg>
  <p><slot></slot><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span></p>
`;

class OteamLoading extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).append(
      template.content.cloneNode(true),
    );
  }

  connectedCallback() {
    const root = document.documentElement;
    const canvas = this.shadowRoot.querySelector("canvas");
    const ctx = typeof Path2D !== "undefined" && canvas.getContext("2d");
    // Keep the vector wordmark and the page's live status without Canvas.
    canvas.hidden = !ctx;
    const draw = ctx && createScene(ctx, this.shadowRoot.querySelectorAll("i"));
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let frame;
    let dark;

    function tick(now) {
      // Share a phase across the file:// shell, HTTP boot page and React
      // replacements, including the case where the old DOM has already gone.
      draw((performance.timeOrigin + now) % duration, dark);
      frame = requestAnimationFrame(tick);
    }

    const sync = () => {
      cancelAnimationFrame(frame);
      dark = root.dataset.theme === "dark";
      this.toggleAttribute("dark", dark);
      if (!draw || document.hidden || !this.isConnected) return;

      // Match the displayed stage, including compact route panels. Skip work
      // entirely when the containing keep-alive route has display:none.
      const scale = Math.min(
        canvas.clientWidth / 720,
        canvas.clientHeight / 452,
      );
      if (!scale) return;
      const density = Math.min(
        2,
        scale * Math.max(1.5, window.devicePixelRatio || 1),
      );
      const width = Math.round(720 * density);
      const height = Math.round(452 * density);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        ctx.setTransform(width / 720, 0, 0, height / 452, 0, 0);
      }
      if (reduced.matches) draw(0, dark);
      else tick(performance.now());
    };

    const theme = new MutationObserver(sync);
    theme.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    const size = new ResizeObserver(sync);
    size.observe(canvas);
    reduced.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    this.stop = () => {
      cancelAnimationFrame(frame);
      size.disconnect();
      theme.disconnect();
      reduced.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }

  disconnectedCallback() {
    this.stop?.();
  }
}

if (!customElements.get("oteam-loading")) {
  customElements.define("oteam-loading", OteamLoading);
}
