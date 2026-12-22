import { createMascots, teams } from "./mascots.js";

export const duration = 6400;

// Coordinates are in a 720 × 452 stage. Retain all paths between frames.
export function createScene(g, dots) {
  const { sin, cos, PI, abs, pow } = Math,
    tau = 2 * PI;
  const mix = (x, y, k) => x + (y - x) * k;
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => {
    const u = clamp(x);
    return u * u * (3 - 2 * u);
  };
  const blend = (t, a, b) => ease((t - a) / (b - a));
  const pulse = (t, x, w) => ease(1 - abs(t - x) / w);
  // t is in seconds. a advances a full turn per loop. All envelopes are 0..1.
  let dark, a, t, spin, fold, burst;
  function enter(x = 0, y = 0, angle = 0, s = 1, sy = s) {
    g.save();
    g.translate(x, y);
    if (angle) g.rotate(angle);
    g.scale(s, sy);
  }
  const leave = () => g.restore();
  function paint(grad, inks) {
    inks.forEach((c, i) =>
      Array.isArray(c)
        ? grad.addColorStop(c[0], c[1])
        : grad.addColorStop(i / (inks.length - 1), c),
    );
    return grad;
  }
  const lin = (x, y, u, v, ...c) =>
    paint(g.createLinearGradient(x, y, u, v), c);
  const rad = (x, y, r, ...c) =>
    paint(g.createRadialGradient(x, y, 0, x, y, r), c);
  function fill(path, c) {
    g.fillStyle = c;
    g.fill(path);
  }
  function line(path, c, w) {
    g.strokeStyle = c;
    g.lineWidth = w;
    g.stroke(path);
  }
  function oval(x, y, rx, ry, c) {
    g.beginPath();
    g.ellipse(x, y, rx, ry, 0, 0, tau);
    g.fillStyle = c;
    g.fill();
  }
  const dot = (x, y, r, c) => oval(x, y, r, r, c);
  function halo(x, y, rx, ry, color, alpha = 1) {
    if (alpha <= 0) return;
    enter(x, y, 0, rx, ry);
    g.globalAlpha *= alpha;
    dot(0, 0, 1, rad(0, 0, 1, color, color + "00"));
    leave();
  }
  const star = new Path2D(
    "M0 -1 Q.17 -.17 1 0 Q.17 .17 0 1 Q-.17 .17 -1 0 Q-.17 -.17 0 -1Z",
  );
  function spark(x, y, r, c, angle = 0) {
    if (r <= 0.01) return;
    enter(x, y, angle, r);
    fill(star, c);
    leave();
  }

  const { head, torso, glove, assistant } = createMascots(g, {
    enter,
    leave,
    fill,
    line,
    lin,
    rad,
    oval,
    dot,
    halo,
    spark,
    pulse,
  });
  // Arc and node positions match the 256-unit Oteam mark.
  const arcColors = [
    ["#39bcff", "#266af3"],
    ["#536fff", "#8b5cfa"],
    ["#895aff", "#30b7ff"],
  ];
  const track = [0, 1, 2].map((i) => {
    const path = new Path2D();
    path.arc(
      0,
      0,
      86,
      -PI / 2 + (i * tau) / 3 - 0.49,
      -PI / 2 + (i * tau) / 3 + 0.49,
    );
    return path;
  });
  const jewel = ["#388bff", "#6b68ff", "#327ffa"];
  function crest(x, y, r, strength) {
    if (strength <= 0.001) return;
    enter(x, y, 0, r / 86);
    g.globalAlpha *= strength;
    halo(0, 15, 145, 129, "#365bb2", 0.42);
    dot(0, 0, 122, lin(-65, -105, 74, 139, "#ffffff", "#c9f8ff", "#8eb3fd"));
    dot(
      0,
      0,
      117,
      rad(-30, -64, 192, "#ffffff", "#f3fcff", "#ddecff", "#a5efff"),
    );
    for (const [i, p] of track.entries()) {
      const q = -PI / 2 + (i * tau) / 3;
      const ink = lin(
        86 * cos(q - 0.5),
        86 * sin(q - 0.5),
        86 * cos(q + 0.5),
        86 * sin(q + 0.5),
        ...arcColors[i],
      );
      line(p, "#e6f6ff", 39);
      line(p, ink, 35);
    }
    leave();
  }
  function core(x, y) {
    const s = 26 + 2.4 * sin(4 * a) - 12 * fold + 10 * burst;
    halo(x, y, 74, 65, "#288afa", 0.44 + 0.17 * fold);
    halo(x, y, 51, 49, "#7bfbff", 0.74);
    halo(x, y, 31, 31, "#ffffff", 0.95);
    enter(x, y, 0.18 * sin(2 * a) + (PI / 2) * spin, s);
    line(star, "#f7ffff", 0.15);
    fill(star, lin(-0.5, -0.5, 0.4, 0.8, "#2accff", "#3879fa", "#6553f4"));
    leave();
    spark(x - 2, y - 3, s * 0.39 * (1 - fold), "#e0fcff");
  }
  function orbitPosition(i, angle, radiusX, radiusY, ox, oy) {
    const depth = sin(angle),
      sway = 1 - fold;
    return {
      x: ox + radiusX * cos(angle),
      y:
        oy +
        radiusY * depth -
        28 * cos(angle) * sway +
        7 * sin(3 * a + 2 * i) * sway,
      depth,
      tilt: 0.14 * sin(angle + PI / 2) * sway + 0.1 * sin(2 * a + i) * sway,
    };
  }
  function particle(i, pos) {
    const { x, y, depth, tilt } = pos;
    const mini =
      (1 - blend(fold, 0.28, 0.81)) * (1.18 + 0.135 * depth + 0.09 * burst);
    const size = blend(fold, 0.4, 0.85);
    if (size > 0.001) {
      const ink = jewel[(i + 2) % 3];
      halo(x, y, 24, 24, ink, 0.41);
      dot(x, y, 7.65 * size, ink);
    }
    if (mini > 0.001) {
      enter(x, y, tilt, mini);
      assistant(i, Math.tanh((x - 360) / 130), t, dark);
      leave();
    }
  }
  function orbit(phase, rx, ry, x, y) {
    // Three tapering, luminous contrails, with a lighter orbital guide.
    enter(x, y);
    g.transform(1, (-28 * (1 - fold)) / rx, 0, 1, 0, 0);
    g.globalAlpha *= 1 - blend(fold, 0.4, 0.86);
    if (g.globalAlpha > 0) {
      g.beginPath();
      g.ellipse(0, 0, rx, ry, 0, 0, tau);
      g.lineWidth = 1.5;
      g.strokeStyle = dark ? "#729eff4d" : "#819ffc45";
      g.stroke();
      g.beginPath();
      g.ellipse(0, 0, rx + 14, ry + 10, 0, 0, tau);
      g.setLineDash([1, 11]);
      g.lineWidth = 2;
      g.strokeStyle = dark ? "#7397ee63" : "#9fb9ff84";
      g.stroke();
      g.setLineDash([]);
      const speed = sin(PI * spin);
      for (let i = 0; i < 3; i++) {
        const end = phase + (i * tau) / 3;
        const len = 1.23 + speed * 0.59;
        const c = teams[i];
        const path = new Path2D();
        for (let k = 0; k <= 30; k++) {
          const u = k / 30,
            b = end - len * (1 - u);
          const thickness = (3 + speed * 2) * u;
          path.lineTo(
            (rx + thickness) * cos(b),
            (ry + thickness) * sin(b) + 7 * sin(3 * a + 2 * i) * u,
          );
        }
        for (let k = 30; k >= 0; k--) {
          const u = k / 30,
            b = end - len * (1 - u);
          const thickness = (3 + speed * 2) * u;
          path.lineTo(
            (rx - thickness) * cos(b),
            (ry - thickness) * sin(b) + 7 * sin(3 * a + 2 * i) * u,
          );
        }
        fill(
          path,
          lin(
            rx * cos(end - len),
            ry * sin(end - len),
            rx * cos(end),
            ry * sin(end),
            c[1] + "00",
            c[1] + "86",
            c[1],
          ),
        );
        for (let j = 0; j < 5; j++) {
          const k = (j / 5 + a / PI) % 1;
          const b = end - 0.11 - len * k;
          const px = (rx + 10 * sin(j * 11)) * cos(b),
            py = (ry + 11 * cos(j * 33)) * sin(b);
          dot(px, py, (3.8 - j * 0.5) * sin(PI * k), c[1] + "b8");
        }
      }
    }
    leave();
  }
  function space() {
    halo(360, 219, 353, 221, dark ? "#26489b" : "#d3e2ff", dark ? 0.49 : 0.87);
    halo(244, 186, 197, 162, "#69e0ff", dark ? 0.12 : 0.17);
    halo(458, 243, 202, 178, "#9673ff", dark ? 0.13 : 0.1);
    const positions = [
      [58, 239, 6],
      [170, 71, 7],
      [225, 35, 3],
      [493, 72, 8],
      [624, 340, 6],
      [649, 210, 7],
      [138, 374, 7],
      [231, 346, 4],
      [511, 340, 5],
      [507, 222, 6],
      [174, 164, 6],
      [425, 59, 4],
    ];
    for (const [i, [x, y, r]] of positions.entries()) {
      const h = sin(a * 2 + i * 2.1);
      const color =
        i % 3 === 0 ? "#977bfe" : i % 3 === 1 ? "#5890ff" : "#29bfed";
      spark(
        x + 5 * cos(a + i),
        y + 6 * h,
        r * (1 + 0.46 * h),
        color + "b0",
        0.23 * h,
      );
      dot(x + 12, y - 9, 1.65, color + "72");
    }
    for (let i = 0; i < 29; i++) {
      const angle = i * 2.4;
      const x = 360 + (285 + 26 * sin(i * 3)) * cos(angle);
      const y = 218 + (168 + 19 * cos(i * 5)) * sin(angle) + 7 * sin(a + i);
      dot(x, y, 1.35 + 0.6 * cos(a * 2 + i), dark ? "#96bcff99" : "#788ee978");
    }
  }
  // Orbit → gather into the Oteam mark → release back onto the same orbit.
  return function draw(ms, isDark) {
    dark = isDark;
    t = ms / 1000;
    a = (tau * ms) / duration;
    spin = blend(t, 0.18, 2.99);
    fold = blend(t, 2.91, 3.95) - blend(t, 4.81, 5.98);
    burst = pulse(t, 5.73, 0.44);
    const joy = blend(t, 3.91, 4.09) - blend(t, 4.67, 4.86);
    const wink =
      0.91 *
      Math.max(
        pulse(t, 0.52, 0.11),
        pulse(t, 2.54, 0.105),
        pulse(t, 3.7, 0.12),
        pulse(t, 5.04, 0.14),
      );
    const speed = sin(PI * spin);
    const rock = sin(2 * a);
    const hop = 8 * sin(a * 2 - 0.2) - 8 * burst + 7 * pulse(t, 3.62, 0.42);
    const cx = 360 + 5 * sin(2 * a) + 8 * speed * cos(spin * tau);
    const cy = 181 + hop - 6 * fold;
    const tilt =
      0.064 * sin(2 * a + 0.32) +
      speed * 0.09 * cos(spin * tau) -
      0.085 * burst;
    const lookX = 2.5 * sin(2 * a) + 6 * speed * cos(spin * tau);
    const lookY = 2.7 * cos(3 * a) + 2 * fold + 3 * speed * sin(spin * tau);
    const starX = cx + 4 * rock,
      starY = cy + 97 + 4 * sin(a * 3) + 14 * fold - 4 * burst;
    const radius = 40 + 1.6 * sin(a * 2);
    const ox = mix(360, starX, fold);
    const converge = blend(fold, 0, 0.7);
    const oy = mix(261, starY, converge);
    const rx = mix(
      272 + 5 * sin(2 * a) + 17 * burst,
      radius,
      blend(fold, 0.15, 1),
    );
    const ry = mix(130 + 4 * cos(2 * a) + 7 * burst, radius, converge);
    const phase =
      (-5 * PI) / 6 +
      tau * spin +
      (0.19 * sin(a * 2) - 0.1) * (1 - fold) -
      0.16 * sin(PI * fold);
    const members = teams.map((_, i) =>
      orbitPosition(i, phase + (i * tau) / 3, rx, ry, ox, oy),
    );
    g.clearRect(0, 0, 720, 452);
    g.lineJoin = "round";
    g.lineCap = "round";
    space();
    halo(
      360,
      356,
      123 + hop,
      21,
      dark ? "#586cfa" : "#5879d5",
      0.26 + 0.14 * fold,
    );
    const release = blend(t, 4.85, 5.8);
    if (release > 0 && release < 1) {
      enter(starX, starY);
      g.globalAlpha = 1 - release;
      g.beginPath();
      g.ellipse(0, 0, 52 + 244 * release, 52 + 83 * release, 0, 0, tau);
      g.strokeStyle = "#82cfff";
      g.lineWidth = 2.7;
      g.stroke();
      leave();
    }
    orbit(phase, rx, ry, ox, oy);
    const behind = (p) => p.depth < 0 && fold < 0.4;
    members.forEach((p, i) => {
      if (behind(p)) particle(i, p);
    });
    torso(cx, cy + 72, tilt, a);
    head(cx, cy, tilt, lookX, lookY, { a, burst, fold, joy, wink });
    const catchLight = pulse(t, 3.98, 0.29);
    const illum = catchLight + burst;
    halo(
      starX,
      starY,
      100 + 32 * illum,
      86 + 32 * illum,
      "#5eeaff",
      0.19 + 0.44 * illum,
    );
    crest(starX, starY, radius, blend(fold, 0.55, 0.89));
    core(starX, starY);
    for (const side of [-1, 1]) {
      const hx = cx + side * (59 + 7 * fold + 27 * burst + 6 * speed);
      const hy =
        cy +
        85 +
        side * 7 * cos(2 * a) +
        4 * sin(a * 3) -
        19 * burst +
        22 * fold;
      glove(side, hx, hy, 0.22 * side, fold);
    }
    members.forEach((p, i) => {
      if (!behind(p)) particle(i, p);
    });
    for (let i = 0; i < 12; i++) {
      const k = t < 4.74 ? blend(t, 3.68, 4.63) : blend(t, 4.85, 6.14);
      const r = (t < 4.74 ? 55 : 59) + (t < 4.74 ? 63 : 172) * k;
      const angle = (i * tau) / 12 + 0.37 + 0.31 * k;
      if (k > 0 && k < 1) {
        const x = starX + r * cos(angle),
          y = starY + r * sin(angle) * 0.64;
        spark(
          x,
          y,
          (i % 2 ? 5 : 9) * sin(PI * k),
          i % 3 ? "#55ceff" : "#9480ff",
          k * 0.3,
        );
      }
    }
    dots.forEach((dot, i) => {
      const k = pow((1 + cos(4 * a - i * 1.05)) / 2, 3);
      dot.style.opacity = 0.34 + 0.66 * k;
      dot.style.transform = "translateY(" + -3.5 * k + "px)";
    });
  };
}
