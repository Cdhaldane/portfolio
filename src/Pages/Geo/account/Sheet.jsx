import { useEffect, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { EASE, IconClose } from "../parts/bits";

/*
 * The sign-in sheet's frame: a veil over the globe and a glass panel that
 * rises from the bottom on a phone and sits in the middle on a laptop. It
 * knows nothing about Clerk, so the page can show it at once ("Loading
 * sign-in…") while the door that does (account/Door.jsx) is still on its way.
 */
const Sheet = ({ onClose, children }) => {
  const reduce = useReducedMotion();
  const ref = useRef(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  return (
    <div className="geo-door" role="dialog" aria-modal="true" aria-labelledby="geo-door-title">
      <motion.button
        type="button"
        className="geo-door-veil"
        aria-label="Close sign-in"
        tabIndex={-1}
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.3 }}
      />
      <motion.div
        ref={ref}
        tabIndex={-1}
        className="geo-door-sheet"
        initial={{ opacity: 0, y: reduce ? 0 : 36 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduce ? 0.15 : 0.5, ease: EASE }}
      >
        <header className="geo-door-head">
          <div>
            <p className="geo-kicker">Geo · your scores</p>
            <h2 id="geo-door-title">Keep score together</h2>
          </div>
          <button type="button" className="geo-round-btn" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
        </header>
        <p className="geo-card-text">Sign in once on this device and Geo remembers you. Each day's score is kept, and lined up against each other's.</p>
        {children}
      </motion.div>
    </div>
  );
};

export default Sheet;
