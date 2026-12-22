// Canvas portraits for the Oteam "星环集结" startup sequence.
const { sin, cos, PI } = Math;
const tau = 2 * PI;
export const teams = [
  ["#96edff", "#229bff", "#2355dc", "#0d2c68", "#5cdfff"],
  ["#b3bcff", "#7267ff", "#4935c9", "#211953", "#91a4ff"],
  ["#94ffe4", "#17c7b5", "#047f8b", "#093847", "#66ffe0"],
];

export function createMascots(
  g,
  { enter, leave, fill, line, lin, rad, oval, dot, halo, spark, pulse },
) {
  // arcTo also works in Chromium 91, before CanvasRenderingContext2D.roundRect.
  function box(x, y, w, h, r, c) {
    g.fillStyle = c;
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
    g.fill();
  }
  // 小 O. Proportions from octop-mascot-tasks and octop-mascot-peek.
  const shell = new Path2D(
    "M-104 7 C-104 -53 -67 -93 0 -93 C68 -93 104 -50 104 6 C106 51 87 79 49 85 C23 89 -24 89 -50 85 C-89 79 -106 53 -104 7Z",
  );
  const visor = new Path2D(
    "M-81 7 C-81 -24 -69 -43 -36 -46 Q0 -50 36 -46 C68 -43 81 -24 81 7 C81 44 65 58 32 59 Q0 61 -32 59 C-65 58 -81 44 -81 7Z",
  );
  const glint = new Path2D("M-72 -5 Q-68 -49 -21 -38 Q-50 -27 -54 -2Z");
  const smile = new Path2D("M-13 3 Q0 -16 13 3");
  const headLight = new Path2D(
    "M-91 -32 C-83 -65 -45 -90 -10 -86 Q-66 -70 -79 -29Z",
  );
  function eye(side, { a, fold, joy, wink }) {
    enter(side * 34, 0);
    halo(0, 0, 27, 29, "#42ebff", 0.46 + 0.16 * fold);
    const open = Math.max(0.09, 1 - wink - 0.93 * joy);
    if (joy < 1) {
      enter(0, 0, 0, 1, open);
      g.globalAlpha *= 1 - joy;
      dot(0, 0, 16.8, "#cbfcff");
      oval(
        -side * 1.05,
        0,
        12.8,
        13.4,
        lin(0, -14, 0, 14, "#112345", "#245175"),
      );
      dot(-4, -4.5, 4.8, "#f1ffff");
      spark(6.7, 5.8, 4.8 + 1.05 * sin(4 * a + side), "#e1ffff");
      leave();
    }
    if (joy > 0) {
      enter();
      g.globalAlpha *= joy;
      line(smile, "#62edff60", 11);
      line(smile, "#dbffff", 6);
      leave();
    }
    leave();
  }
  function headset(side) {
    enter(side * 108, 6, 0, side, 1);
    oval(
      6,
      0,
      21,
      26,
      lin(3, -23, 16, 22, "#b1e8ff", "#7fbdff", "#949aff", "#8269d8"),
    );
    halo(14, -8, 12, 17, "#cdfaff", 0.8);
    box(
      -15,
      -36,
      27,
      72,
      13,
      lin(1, -36, 1, 36, "#a4eaff", "#7acbff", "#818fff", "#6940ce"),
    );
    box(
      -15,
      -36,
      27,
      72,
      13,
      lin(-14, 0, 13, 0, "#2639a084", "#ffffff10", "#f0ffff42", "#3824aa72"),
    );
    halo(4, -18, 8, 16, "#e8fbff", 0.55);
    leave();
  }
  function ring(x, y, tilt, { a, fold, burst }) {
    enter(x, y, tilt);
    const width = 1 + 0.07 * fold + 0.1 * burst;
    g.scale(width, 1 + 0.1 * sin(3 * a));
    halo(0, 1, 70, 34, "#559aff", 0.33 + 0.23 * fold);
    const p = new Path2D();
    p.ellipse(0, 0, 40, 16.4, 0, 0, tau);
    p.ellipse(0, 0, 27, 5.4, 0, 0, tau, true);
    fill(p, lin(-37, -6, 35, 7, "#8eeaff", "#55acfb", "#6370ef", "#6345d5"));
    fill(
      p,
      lin(0, -16, 0, 16, "#ffffff94", "#ffffff00", "#3131ab59", "#d9e7ff71"),
    );
    halo(-19, -8, 12, 3, "#ffffff", 0.82);
    halo(11, 10, 16, 4, "#fff4ff", 0.73);
    halo(0, 0, 30, 7, "#c4f6ff", 0.56);
    leave();
  }
  function head(x, y, angle, lookX, lookY, motion) {
    const { a, burst, fold } = motion;
    enter(x, y, angle);
    ring(
      3 * sin(2 * a),
      -120 - 3 * cos(3 * a) - 9 * burst,
      0.08 * sin(a * 2) - angle * 0.6,
      motion,
    );
    headset(-1);
    headset(1);
    halo(0, 33, 126, 86, "#3755bb", 0.26);
    fill(
      shell,
      rad(
        -38,
        -57,
        166,
        "#ffffff",
        [0.39, "#f4f9ff"],
        [0.68, "#d5e2fa"],
        [0.87, "#adc2e2"],
        "#869fcd",
      ),
    );
    fill(
      shell,
      lin(0, -92, 0, 87, "#d7e2f055", "#ffffff00", "#d6f2ff44", "#699add9f"),
    );
    line(shell, lin(-100, -60, 95, 70, "#ffffff", "#c7dcff", "#859bcb"), 1.3);
    g.save();
    g.clip(shell);
    halo(-82, -10, 49, 117, "#c4f3ff", 0.67);
    halo(74, 48, 61, 60, "#9481f4", 0.42);
    halo(-12, 81, 79, 37, "#78dfff", 0.81);
    halo(1, -87, 46, 9, "#7d89dd", 0.26);
    fill(
      headLight,
      lin(-20, -100, -90, -33, "#ffffff16", "#ffffff90", "#ffffff03"),
    );
    g.restore();
    enter(lookX * 0.55, lookY * 0.55);
    line(visor, lin(0, -48, 0, 60, "#aebbd7", "#d9ecff", "#ecfbff"), 8);
    line(visor, lin(0, -48, 0, 60, "#727ea0", "#57689e", "#6175ac"), 3.4);
    fill(visor, rad(0, 14, 89, "#172a54", "#101e42", "#0b142e", "#22294a"));
    g.save();
    g.clip(visor);
    halo(10, 59, 83, 34, "#3584fd", 0.36 + 0.24 * fold);
    for (const side of [-1, 1]) {
      halo(side * 52, 23, 21, 16, "#8254ff", 0.89);
      halo(side * 52, 23, 13, 9, "#bb86ff", 0.43);
    }
    enter(lookX, lookY + 1);
    eye(-1, motion);
    eye(1, motion);
    leave();
    fill(glint, lin(-68, -42, -38, 0, "#ffffff72", "#e8f5ff36", "#dbe9ff0a"));
    g.restore();
    leave();
    leave();
  }
  function glove(side, x, y, angle, fold) {
    enter(x, y, angle);
    halo(0, 8, 35, 31, "#324b94", 0.42);
    dot(
      0,
      0,
      23.8,
      rad(-6, -10, 36, "#ffffff", "#f0f6ff", "#d1def4", "#8ca4d2"),
    );
    halo(-side * 16, 3, 8, 17, "#79e9ff", 0.62 + 0.25 * fold);
    halo(-6, -10, 11, 10, "#ffffff", 0.94);
    leave();
  }
  function torso(x, y, tilt, a) {
    enter(x, y, tilt * 0.45);
    for (const side of [-1, 1]) {
      enter(
        31 * side,
        38 + side * 4 * sin(3 * a),
        side * (0.15 + 0.11 * sin(3 * a)),
      );
      oval(0, 0, 24, 36, rad(-7, 13, 45, "#e9f4ff", "#b9cae6", "#607eba"));
      halo(-9, 17, 12, 15, "#ffffff", 0.52);
      leave();
    }
    oval(
      0,
      0,
      69,
      52,
      lin(0, -8, 0, 55, "#8aabdc", "#c1e3ff", "#eff3ff", "#95aad2"),
    );
    halo(0, 33, 58, 29, "#6ba2f9", 0.54);
    leave();
  }
  // The three project roles have distinct ears, eye shapes and headpieces.
  const bolt = new Path2D("M0 -3 L-7 5 H-3 L-5 11 L3 2 H-1 L2 -3Z");
  const shield = new Path2D("M0 -9 L9 -5 V1 Q9 7 0 12 Q-9 7 -9 1 V-5Z");
  const tickMark = new Path2D("M-4 1 L-1 4 L5 -2");
  const sharpEye = new Path2D("M-5 -4 L6 -1 Q6 7 0 6 Q-5 6 -5 -4Z");
  const eyebrow = new Path2D("M-19 -17 Q-6 -33 20 -22");
  const roleFace = new Path2D(
    "M-22 3 Q-22 -10 -8 -10 H9 Q22 -10 22 3 Q22 15 9 15 H-9 Q-22 15 -22 3Z",
  );
  function assistant(i, turn, t, dark) {
    const [ice, body, rim, glass, lamp] = teams[i];
    halo(1, 7, 57, 46, body, dark ? 0.46 : 0.3);
    for (const side of [-1, 1]) {
      enter(side * 30, 2, 0, side, 1);
      box(-4, -9, 11, 18, 5, lin(0, -9, 0, 9, ice, body, rim));
      if (i === 1) {
        enter(7, -6, 0, 1.28);
        fill(bolt, lin(0, -4, 0, 10, "#56e2ff", "#6b64ff"));
        leave();
      }
      leave();
    }
    box(-30, -24, 60, 50, 21, lin(0, -24, 0, 26, ice, body, rim));
    box(
      -30,
      -24,
      60,
      50,
      21,
      rad(-15, -18, 50, "#ffffff70", "#ffffff00", "#132fab2e"),
    );
    halo(-13, -18, 12, 4, "#edffff", 0.87);
    if (i === 0) {
      line(eyebrow, ice, 3.1);
      enter(0, -17, -0.24);
      g.beginPath();
      g.ellipse(0, 0, 32, 7, 0, 0.5, PI + 0.48);
      g.strokeStyle = "#90ecff";
      g.lineWidth = 2.8;
      g.stroke();
      dot(30, 3, 4.7, rad(29, 1, 8, "#ffffff", lamp, body));
      leave();
    } else if (i === 1) {
      box(-8, -30, 16, 8, 4, rim);
      dot(0, -26, 2.5, lamp);
    } else {
      enter(0, -23);
      line(shield, "#ecfff7", 3.2);
      fill(shield, lin(-2, -8, 3, 10, "#36d39e", "#028268"));
      line(tickMark, "white", 2.7);
      leave();
    }
    enter(-turn * 3, 0);
    line(roleFace, "#d0ffff65", 2);
    fill(roleFace, lin(0, -9, 0, 15, "#091535", glass));
    for (const side of [-1, 1]) {
      enter(
        side * 9,
        2,
        0,
        -side,
        Math.max(0.1, 1 - pulse(t, 2.6 + 0.17 * i, 0.095)),
      );
      halo(0, 0, 10, 11, lamp, 0.43);
      if (i === 0) spark(0, 0, 7.4, "#ffffff");
      if (i === 1) fill(sharpEye, "#f4ffff");
      if (i === 2) box(-3.2, -5.7, 6.4, 11.4, 3.2, "#f3ffff");
      leave();
    }
    leave();
  }

  return { head, torso, glove, assistant };
}
