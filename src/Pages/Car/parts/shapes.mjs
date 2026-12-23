/*
 * Drawings as path data: the dials of the cluster, the two cars, and an icon
 * for every job. Plain functions and strings, so they can be drawn and looked
 * at without a page.
 */

// --- Dials ------------------------------------------------------------------------------------
// A dial fills a box of 200 by 150 around (100, 100) and opens 240 degrees, from lower left to lower right.

const angle = (p) => -120 + 240 * p;
export function point(p, r) {
  const a = ((angle(p) - 90) * Math.PI) / 180;
  return [100 + r * Math.cos(a), 100 + r * Math.sin(a)].map((n) => Number(n.toFixed(1)));
}
/** @param n how many parts, with a tick at each end; @param skip leaves out every nth, where a longer one stands */
export const ticks = (n, from, to, skip = 0) =>
  Array.from({ length: n + 1 }, (_, i) => (skip && i % skip === 0 ? "" : `M${point(i / n, from)}L${point(i / n, to)}`)).join("");
export const arc = (from, to, r) => `M${point(from, r)}A${r} ${r} 0 ${(to - from) * 240 > 180 ? 1 : 0} 1 ${point(to, r)}`;

/** Round numbers around a range, in at most eight steps: -20 to 130 becomes -20 to 140 by 20. */
export function scaleOf(low, high) {
  const power = 10 ** Math.floor(Math.log10((high - low) / 8));
  const step = [1, 2, 2.5, 5, 10, 20].map((n) => n * power).find((s) => Math.ceil(high / s - 1e-6) - Math.floor(low / s + 1e-6) <= 8);
  const first = Math.floor(low / step + 1e-6);
  const steps = Math.ceil(high / step - 1e-6) - first;
  const marks = Array.from({ length: steps + 1 }, (_, i) => Number(((first + i) * step).toPrecision(6)));
  return { low: marks[0], high: marks[steps], steps, marks };
}

/** Where a reading stands on its dial, from 0 to 1. Beyond the ends the needle rests at the end. */
export const place = ({ low, high }, v) => Math.min(1, Math.max(0, (v - low) / (high - low)));

/** The stretches of a dial that `isBad` calls bad, so that the red on it is the rule itself. */
export function zones({ low, high }, isBad) {
  const N = 240;
  const out = [];
  let from = null;
  for (let i = 0; i <= N; i++) {
    const bad = isBad(low + ((high - low) * i) / N);
    if (bad && from === null) from = i;
    if (from !== null && (!bad || i === N)) {
      if (i > from) out.push([from / N, i / N]);
      from = null;
    }
  }
  return out;
}

// --- Cars -------------------------------------------------------------------------------------
// In a box of 120 by 44, facing right.

export const SHAPES = {
  golf: {
    body: "M21 33H13C11 33 10 31.6 10 29.5L10.6 22C11 18.5 12.5 16.5 14 14L16.6 8.2C17.4 6.6 18.8 5.7 20.8 5.4C33 4 46 4.1 55.5 6C61 7.2 70.5 13.6 76.5 17.6C88 18.4 99.5 20 104.8 22.8C108.4 24.8 109.6 28 109.2 31C109 32.4 108.2 33 106.8 33H99A9 9 0 0 0 81 33H39A9 9 0 0 0 21 33Z",
    glass: "M19 17L21.8 9.4C32 7.9 44.5 8 54 9.6C58.5 10.5 64 14 68.5 17ZM41.5 8.4L43 17",
    lamp: "M96 23.2L103.4 24.6L99.2 26.8Z",
    beam: "M106 24L132 17V36Z",
    wheels: [30, 90, 7],
  },
  cayenne: {
    body: "M18 33H10.5C8 33 6.6 31.4 6.6 29L7.2 20C7.6 16.6 9.4 14.6 12 12.2L20.5 5.4C22.6 3.8 25 2.8 28 2.5C39.5 1.4 51 1.6 59.5 3.7C65.5 5.3 73.5 10.8 79.5 14.8C91 15.2 103 16.6 109.4 20.2C113.4 22.6 115 26.6 114.6 30.4C114.4 32.2 113.4 33 111.6 33H106A10.5 10.5 0 0 0 85 33H39A10.5 10.5 0 0 0 18 33Z",
    glass: "M17 14.6L25.6 7.4C27.4 6 29.4 5.7 31.4 5.6C41.5 5 50.5 5.2 57.5 6.7C62.5 7.9 67.5 11.4 71.5 14.6ZM45.5 5.3L47.2 14.6",
    lamp: "M99.5 20.4C104 20.4 108.4 21.8 110 24.6C106 25 101.4 23.8 99.5 20.4Z",
    beam: "M112 22L138 14V35Z",
    wheels: [28.5, 95.5, 8.2],
  },
};

// --- Icons ------------------------------------------------------------------------------------
// In a box of 24 by 24, drawn as lines.

const ring = (r) => `M12 ${12 - r}a${r} ${r} 0 100 ${2 * r} ${r} ${r} 0 000-${2 * r}z`;

export const ICONS = {
  watch: "M3 12h4l2.5-6 4 12 2.5-6h5",
  faultNow: "M12 4l9 16H3zM12 10v4.5M12 17.2v.01",
  handle: "M7.5 8a4 4 0 100 8 4 4 0 000-8zM11.5 12H21M17.5 12v3.5M20.8 12v2.5",
  engine: "M4 17.5a8.5 8.5 0 1116 0M12 16.5l4-6.5",
  charge: "M13 3L6 13.5h5L10 21l7.5-11h-5z",
  brakes: `${ring(5.5)}M12 9.3v3.2M12 14.8v.01M5 5a10 10 0 000 14M19 5a10 10 0 010 14`,
  level: "M4 20.5h16M12 3.5v13M8.5 7L12 3.5 15.5 7M8.5 13l3.5 3.5 3.5-3.5",
  trims: "M12 3.5c3.5 4.2 5.5 7 5.5 10a5.5 5.5 0 01-11 0c0-3 2-5.8 5.5-10zM12 16a2.5 2.5 0 01-2.5-2.5",
  thermostat: "M10 13.5V5.5a2 2 0 014 0v8a4 4 0 11-4 0zM12 9v7.5",
  reminder: "M5 6h14v14H5zM5 10h14M9 3.5V7M15 3.5V7M9 15l2 2 4-4",
  battery: "M3 8h18v11H3zM6 8V5.5h3V8M15 8V5.5h3V8M6.5 13.5h4M13.5 13.5h4M15.5 11.5v4",
  pads: `M19.6 14.5A8 8 0 119.5 4.4M12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5zM13.5 3a9.2 9.2 0 017.5 7.5l-4 .7a5.2 5.2 0 00-4.2-4.2z`,
  steering: `${ring(8.5)}${ring(2)}M10 12H3.8M14 12h6.2M12 14v6.4`,
  throttle: `${ring(8.5)}M6 18l4.6-4.6M13.4 10.6L18 6${ring(2)}`,
  emissions: "M7 18.5a4 4 0 01-.3-8 5.6 5.6 0 0110.8 1 3.6 3.6 0 01-.2 7zM9.3 13.9l2 2 3.6-3.7",
  outputs: "M11 6c5 0 8.5 2.5 8.5 6s-3.5 6-8.5 6c-1.2-1.6-1.8-3.6-1.8-6s.6-4.4 1.8-6zM3 7.8l3.2.7M3 12h3.2M3 16.2l3.2-.7",
  basic: `${ring(6.5)}M12 2.5V8M12 16v5.5M2.5 12H8M16 12h5.5`,
  coding: "M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14",
  adapt: "M5 4v6M5 14v6M12 4v2M12 10v10M19 4v9M19 17v3M3 12h4M10 8h4M17 15h4",
};
