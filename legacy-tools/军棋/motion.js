import { options } from "./engine.js?v=formation";

export const xy = (i, rotate) => {
  const n = rotate ? 59 - i : i;
  return [10 + (n % 5) * 20, 4 + Math.floor(n / 5) * 8.1 + (n >= 30 ? 1.5 : 0)];
};

// Logs only contain endpoints. Intermediate stations are unchanged after a
// move. The engineer's shortest path also covers every legal straight move,
// so we can retrace even a masked piece without knowing its rank.
export function traceMove(v, board, last) {
  if (last?.from === undefined) return [];
  const { from, to, seat } = last;
  const before = board.slice();
  before[from] = { s: v.colors[seat], k: 3 };
  before[to] = null;
  return (
    options({ ...v, board: before, turn: seat }, from).get(to) || [from, to]
  );
}

export function trail(points, tone) {
  const arrows = points.slice(1).map(([x, y], i) => {
    const [u, w] = points[i];
    const angle = (Math.atan2(y - w, x - u) * 180) / Math.PI;
    return `<path transform="translate(${(x + u) / 2} ${(y + w) / 2}) rotate(${angle})" d="M-1.2 -1.6 L1.3 0 L-1.2 1.6 Z"/>`;
  });
  const coords = points.join(" ");
  return `<svg class="tracks trail ${tone}" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
    <polyline points="${coords}" stroke="#fff5d3" stroke-width="1.85"/>
    <polyline points="${coords}" stroke="currentColor" stroke-width=".98"/>
    ${arrows.join("")}
  </svg>`;
}

function impact(layer, delay, mutual) {
  const burst = document.createElement("span");
  burst.className = "burst" + (mutual ? " mutual" : "");
  burst.style.setProperty("--hit", delay + "ms");
  layer.append(burst);
  const count = mutual ? 22 : 14;
  for (let i = 0; i < count; i++) {
    const spark = document.createElement("i");
    const angle = (360 * i) / count + 9;
    const reach = (mutual ? 78 : 59) + (i % 3) * 14;
    const ray = `rotate(${angle}deg) translateX(`;
    spark.animate(
      [
        { transform: ray + "5%) scaleX(.4)", opacity: 1 },
        {
          transform: ray + reach * 0.6 + "%) scaleX(1)",
          opacity: 1,
          offset: 0.32,
        },
        { transform: ray + reach + "%) scaleX(.12)", opacity: 0 },
      ],
      {
        delay,
        duration: 330 + (i % 3) * 45,
        easing: "ease-out",
        fill: "forwards",
      },
    );
    burst.append(spark);
  }
}

function land(piece, delay, lost, side) {
  piece.animate(
    lost
      ? [
          { transform: "scale(1)", opacity: 1 },
          { transform: "scale(1.12)", filter: "brightness(2)", offset: 0.2 },
          {
            transform: `translate(${side * 45}%, -48%) rotate(${side * 32}deg) scale(.3)`,
            opacity: 0,
          },
        ]
      : [
          { transform: "scale(1)" },
          { transform: "scale(1.1,.88)", offset: 0.28 },
          { transform: "scale(.97,1.04)", offset: 0.65 },
          { transform: "scale(1)" },
        ],
    { delay, duration: lost ? 270 : 185, easing: "ease-out", fill: "forwards" },
  );
}

// The new position is already rendered. Temporarily cover its destination
// with the two old, seat-visible pieces, then reveal the actual result.
export function animateMove(cell, mover, target, points, won, done) {
  const layer = document.createElement("span");
  layer.className = "motion";
  layer.setAttribute("aria-hidden", "true");
  const face = cell.querySelector(".piece");
  cell.append(layer);
  if (!points.length) {
    const revealed = face.cloneNode(true);
    layer.append(target, revealed);
    target.animate(
      [{ transform: "rotateY(0)" }, { transform: "rotateY(90deg)" }],
      { duration: 130, fill: "forwards" },
    );
    revealed.animate(
      [{ transform: "rotateY(-90deg)" }, { transform: "rotateY(0)" }],
      { delay: 130, duration: 170, fill: "backwards" },
    );
  } else {
    const flight = document.createElement("span");
    flight.className = "flight";
    if (target) layer.append(target);
    layer.append(flight);
    flight.append(mover);
    const [endX, endY] = points.at(-1);
    const duration = Math.min(760, 260 + (points.length - 2) * 64);
    // Percentage translations are relative to the 17% × 6.9% station.
    flight.animate(
      points.map(([x, y]) => ({
        transform: `translate(${((x - endX) / 17) * 100}%, ${((y - endY) / 6.9) * 100}%)`,
      })),
      { duration, easing: "cubic-bezier(.32,0,.35,1)" },
    );
    mover.animate(
      [
        { transform: "scale(1)" },
        {
          transform: "scale(1.16) translateY(-9%)",
          filter: "drop-shadow(0 7px 4px #43261188)",
          offset: 0.42,
        },
        { transform: "scale(1)" },
      ],
      duration,
    );
    land(mover, duration, !won, -1);
    if (target) {
      land(target, duration, won || !face, 1);
      impact(layer, duration, !face);
    }
  }
  Promise.allSettled(
    layer.getAnimations({ subtree: true }).map((a) => a.finished),
  ).then(() => {
    if (!layer.isConnected) return;
    layer.remove();
    done();
  });
}
