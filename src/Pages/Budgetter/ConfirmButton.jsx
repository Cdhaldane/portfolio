import { useState } from "react";

/*
 * A button that asks once more, right where it is, before doing something
 * that takes data or access away. (window.confirm looks like the browser's
 * warning, not ours, and some installed apps don't show it at all.)
 */
const ConfirmButton = ({ children, question, yes, onConfirm, disabled, className = "" }) => {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className={`bud-btn ${className}`} disabled={disabled} onClick={() => setAsking(true)}>
        {children}
      </button>
    );
  }
  return (
    <span
      className="bud-confirm"
      role="group"
      aria-label={question}
      onKeyDown={(e) => {
        if (e.key === "Escape") setAsking(false);
      }}
    >
      <span className="bud-confirm-q">{question}</span>
      <button
        type="button"
        className="bud-btn bud-btn--danger"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {yes}
      </button>
      {/* Focus starts on the way out, so Enter twice never deletes. */}
      <button type="button" className="bud-btn" autoFocus onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  );
};

export default ConfirmButton;
