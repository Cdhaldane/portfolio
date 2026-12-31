// Chart geometry shared by the Budgetter SVG charts. Kept separate from
// format.js (which is money/date text) because these are pure drawing maths —
// and because two surfaces drawing bars from two copies of `topRoundedBar`
// would eventually drift apart, which is exactly how a design system rots.
import { useEffect, useState } from "react";

/**
 * How wide an element is on screen: `const [ref, width] = useWidth(720)`.
 * A chart drawn at that width keeps its text at a readable size everywhere.
 * A hidden tab measures 0, which is ignored.
 */
export const useWidth = (fallback) => {
  const [node, setNode] = useState(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    if (!node || !window.ResizeObserver) return undefined;
    const watch = new window.ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width);
      if (next > 0) setWidth(next);
    });
    watch.observe(node);
    return () => watch.disconnect();
  }, [node]);
  return [setNode, width];
};

/** Round a max up to a clean axis top: 1, 2, 2.5, 5 or 10 x a power of ten. */
export const niceMax = (v) => {
  if (v <= 0) return 100;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (m * exp >= v) return m * exp;
  }
  return 10 * exp;
};

/**
 * Bar path with a 4px rounded data-end and a square baseline end (the house
 * mark spec). Radius shrinks for short/thin bars so a 3px sliver still reads
 * as a rectangle instead of a lozenge.
 */
export const topRoundedBar = (x, y, w, h) => {
  const r = Math.min(4, h, w / 2);
  const yb = y + h;
  return `M ${x} ${yb} L ${x} ${y + r} Q ${x} ${y} ${x + r} ${y} L ${x + w - r} ${y} Q ${x + w} ${y} ${x + w} ${y + r} L ${x + w} ${yb} Z`;
};

/**
 * Mirror of topRoundedBar for bars hanging BELOW a zero baseline (diverging
 * charts): square top edge on the baseline, 4px rounded data-end at the
 * bottom. (x, y) is the top-left corner as usual.
 */
export const bottomRoundedBar = (x, y, w, h) => {
  const r = Math.min(4, h, w / 2);
  const yb = y + h;
  return `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${yb - r} Q ${x + w} ${yb} ${x + w - r} ${yb} L ${x + r} ${yb} Q ${x} ${yb} ${x} ${yb - r} Z`;
};
