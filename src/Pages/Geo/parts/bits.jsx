import { Fragment, createContext, useContext, useEffect, useRef, useState } from "react";
import { animate, motion, useReducedMotion } from "framer-motion";
import { clock } from "../core/game.mjs";

/* Small shared pieces: the easing, the scene handle, pinned labels, type and icons. */

export const EASE = [0.16, 1, 0.3, 1]; // CLAUDE.md §1: expressive but quick

/** The globe's handle (scene/globe.mjs), or null until it is up. */
export const GlobeContext = createContext(null);

/**
 * A chip pinned to a place on the globe. The scene writes --x and --y on the
 * outer element every frame; CSS does the moving (Geo.css, .geo-pinned).
 */
export const Pinned = ({ at, lift = 0, className = "", children }) => {
  const globe = useContext(GlobeContext);
  const ref = useRef(null);
  const [lon, lat] = at;

  useEffect(() => {
    if (!globe || !ref.current) return undefined;
    return globe.attachLabel(ref.current, { at: [lon, lat], lift });
  }, [globe, lon, lat, lift]);

  return (
    <div ref={ref} className={`geo-pinned ${className}`}>
      <div className="geo-pinned-anchor">
        <motion.div
          className="geo-pinned-body"
          initial={{ opacity: 0, y: 10, scale: 0.9 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          transition={{ duration: 0.4, ease: EASE }}
        >
          {children}
        </motion.div>
      </div>
    </div>
  );
};

/** Type that arrives a letter at a time, each rising out of its own line. */
export const Kinetic = ({ text, delay = 0, step = 0.026 }) => {
  const reduce = useReducedMotion();
  let n = 0;
  return (
    <span className="geo-kinetic" aria-label={text}>
      {text.split(" ").map((word, w) => (
        <Fragment key={`${word}-${w}`}>
          {/* A real space, so lines can break between words and it collapses when they do. */}
          {w > 0 && " "}
          <span className="geo-kinetic-word" aria-hidden="true">
            {Array.from(word).map((ch, i) => {
              const at = delay + n++ * step;
              return (
                <motion.span
                  className="geo-kinetic-letter"
                  key={i}
                  initial={reduce ? { opacity: 0 } : { y: "108%", rotate: 7, opacity: 0 }}
                  animate={reduce ? { opacity: 1 } : { y: 0, rotate: 0, opacity: 1 }}
                  transition={{ duration: reduce ? 0.15 : 0.7, ease: EASE, delay: reduce ? 0 : at }}
                >
                  {ch}
                </motion.span>
              );
            })}
          </span>
        </Fragment>
      ))}
    </span>
  );
};

/** A number that counts up once. Writes textContent itself: no re-render per frame. */
export const CountUp = ({ value, className }) => {
  const ref = useRef(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    if (reduce) {
      el.textContent = String(value);
      return undefined;
    }
    const controls = animate(0, value, {
      duration: 1.1,
      ease: EASE,
      onUpdate: (v) => {
        el.textContent = String(Math.round(v));
      },
    });
    return () => controls.stop();
  }, [value, reduce]);

  return (
    <span ref={ref} className={className}>
      {value}
    </span>
  );
};

/** Ticks down to a time, once a second; calls onDone when it gets there. */
export const Countdown = ({ until, onDone }) => {
  const [left, setLeft] = useState(() => until - Date.now());
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    const tick = () => {
      const ms = until - Date.now();
      setLeft(ms);
      if (ms <= 0) done.current?.();
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [until]);

  return <span className="geo-mono">{clock(Math.max(0, left))}</span>;
};

/* ------------------------------------------------------------------ icons -- */

const Svg = ({ children }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);

export const IconBack = () => (
  <Svg>
    <path d="M15 5l-7 7 7 7" />
  </Svg>
);
export const IconNext = () => (
  <Svg>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </Svg>
);
export const IconPlus = () => (
  <Svg>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);
export const IconMinus = () => (
  <Svg>
    <path d="M5 12h14" />
  </Svg>
);
export const IconHome = () => (
  <Svg>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
  </Svg>
);
export const IconGlobe = () => (
  <Svg>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18" />
  </Svg>
);
export const IconMap = () => (
  <Svg>
    <path d="M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5z" />
    <path d="M9 4v13.5M15 6.5V20" />
  </Svg>
);
export const IconClose = () => (
  <Svg>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);
export const IconShare = () => (
  <Svg>
    <path d="M12 15V3M8 7l4-4 4 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7" />
  </Svg>
);
/** Points north; rotate it to a bearing with --deg. */
export const IconArrow = () => (
  <Svg>
    <path d="M12 20V4M6 10l6-6 6 6" />
  </Svg>
);
